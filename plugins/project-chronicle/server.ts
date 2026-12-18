import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { createChronicleStore, type ChronicleStore } from "./db.js";
import {
  classifyModuleForThread,
  formatChronicleSentence,
} from "./shared/categorizer.js";
import {
  chronicleRpcContract,
  projectDocTag,
  threadBacklinkTag,
  type ProjectChronicleDocument,
} from "./shared/contract.js";
import {
  buildEmptyProjectHtml,
  extractHandoffSourceThreadId,
  extractLinkedSessionIds,
  insertSessionSentenceIntoHtml,
  replaceSessionIdInHtml,
} from "./shared/doc-html.js";

const THREAD_SYNC_LIMIT = 200;

interface ThreadSnapshot {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
  sectionId: string | null;
  parentThreadId: string | null;
  sourceThreadId?: string | null;
  originPluginId?: string | null;
  deletedAt: number | null;
  createdAt: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveThreadRawText(thread: ThreadSnapshot): string {
  const explicit = thread.title?.trim();
  if (explicit) return explicit;
  const fallback = thread.titleFallback?.trim();
  if (fallback) return fallback;
  return `会话 ${thread.id.slice(0, 8)}`;
}

async function readSectionNameMap(
  bb: BbPluginApi,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const sections = await bb.sdk.threadSections.list();
    for (const section of sections) {
      map.set(section.id, section.name);
    }
  } catch (error) {
    bb.log.debug(
      `Could not list thread sections during sync: ${errorMessage(error)}`,
    );
  }
  return map;
}

async function readProjectDisplayName(
  bb: BbPluginApi,
  projectId: string,
): Promise<string | undefined> {
  try {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    return projects.find((project) => project.id === projectId)?.name;
  } catch {
    return undefined;
  }
}

function invalidateProject(bb: BbPluginApi, projectId: string): void {
  bb.rpc.experimental_invalidate([projectDocTag(projectId)]);
}

function invalidateSessions(
  bb: BbPluginApi,
  sessionIds: readonly string[],
): void {
  if (sessionIds.length === 0) return;
  bb.rpc.experimental_invalidate(
    sessionIds.map((sessionId) => threadBacklinkTag(sessionId)),
  );
}

async function ensureProjectDocument(
  bb: BbPluginApi,
  store: ChronicleStore,
  projectId: string,
): Promise<ProjectChronicleDocument> {
  const existing = store.getDocument(projectId);
  if (existing) {
    return existing;
  }
  const projectName = await readProjectDisplayName(bb, projectId);
  const created = store.saveDocument({
    projectId,
    contentHtml: buildEmptyProjectHtml(projectName),
  });
  return created.document;
}

function relinkHandoffInDoc(
  bb: BbPluginApi,
  store: ChronicleStore,
  thread: ThreadSnapshot,
): boolean {
  if (thread.deletedAt !== null || thread.parentThreadId !== null) return false;
  const sourceThreadId = extractHandoffSourceThreadId(thread);
  if (!sourceThreadId || sourceThreadId === thread.id) return false;

  const existing = store.getDocument(thread.projectId);
  if (!existing) return false;

  const { html: nextHtml, replaced } = replaceSessionIdInHtml(
    existing.contentHtml,
    sourceThreadId,
    thread.id,
  );
  if (!replaced) return false;

  const saved = store.saveDocument({
    projectId: thread.projectId,
    contentHtml: nextHtml,
  });
  invalidateProject(bb, thread.projectId);
  invalidateSessions(bb, [
    ...new Set([sourceThreadId, thread.id, ...saved.affectedSessionIds]),
  ]);
  return true;
}

async function syncProjectThreadsIntoDoc(
  bb: BbPluginApi,
  store: ChronicleStore,
  projectId: string,
): Promise<{ document: ProjectChronicleDocument; addedCount: number }> {
  let activeThreads: ThreadSnapshot[] = [];
  let archivedThreads: ThreadSnapshot[] = [];
  try {
    const [active, archived] = await Promise.all([
      bb.sdk.threads.list({
        projectId,
        archived: false,
        hasParent: false,
        limit: THREAD_SYNC_LIMIT,
      }),
      bb.sdk.threads.list({
        projectId,
        archived: true,
        hasParent: false,
        limit: THREAD_SYNC_LIMIT,
      }),
    ]);
    activeThreads = active;
    archivedThreads = archived;
  } catch (error) {
    bb.log.warn(
      `Could not sync threads for project ${projectId}: ${errorMessage(error)}`,
    );
    const document = await ensureProjectDocument(bb, store, projectId);
    return { document, addedCount: 0 };
  }

  const sectionNames = await readSectionNameMap(bb);
  const allThreads = [...activeThreads, ...archivedThreads]
    .filter(
      (thread) => thread.deletedAt === null && thread.parentThreadId === null,
    )
    .sort((left, right) => left.createdAt - right.createdAt);

  const existing = store.getDocument(projectId);
  const projectName = existing
    ? undefined
    : await readProjectDisplayName(bb, projectId);
  let nextHtml = existing?.contentHtml.trim()
    ? existing.contentHtml
    : buildEmptyProjectHtml(projectName);

  const alreadyLinked = extractLinkedSessionIds(nextHtml);
  let addedCount = 0;
  let relinked = false;

  for (const thread of allThreads) {
    if (alreadyLinked.has(thread.id)) continue;

    const handoffSourceId = extractHandoffSourceThreadId(thread);
    if (handoffSourceId) {
      if (alreadyLinked.has(handoffSourceId)) {
        const replacedResult = replaceSessionIdInHtml(
          nextHtml,
          handoffSourceId,
          thread.id,
        );
        if (replacedResult.replaced) {
          nextHtml = replacedResult.html;
          alreadyLinked.delete(handoffSourceId);
          alreadyLinked.add(thread.id);
          relinked = true;
        }
      }
      continue;
    }

    alreadyLinked.add(thread.id);

    const rawText = resolveThreadRawText(thread);
    const sectionName = thread.sectionId
      ? (sectionNames.get(thread.sectionId) ?? null)
      : null;
    const classified = classifyModuleForThread({
      title: rawText,
      sectionName,
    });
    nextHtml = insertSessionSentenceIntoHtml(nextHtml, {
      headingTitle: classified.title,
      headingSummary: classified.summary,
      sessionId: thread.id,
      sentence: formatChronicleSentence(rawText),
      createdAt: thread.createdAt,
    });
    addedCount += 1;
  }

  if (!existing || addedCount > 0 || relinked) {
    const saved = store.saveDocument({
      projectId,
      contentHtml: nextHtml,
    });
    invalidateSessions(bb, saved.affectedSessionIds);
    return { document: saved.document, addedCount };
  }

  return { document: existing, addedCount: 0 };
}

export function createChronicleRpcHandlers(
  bb: BbPluginApi,
  store: ChronicleStore,
): PluginRpcHandlers<typeof chronicleRpcContract> {
  return {
    async getProjectDocument({ projectId }) {
      return ensureProjectDocument(bb, store, projectId);
    },

    saveProjectDocument({ projectId, contentHtml, collapsedHeadingKeys }) {
      const saved = store.saveDocument({
        projectId,
        contentHtml,
        collapsedHeadingKeys,
      });
      invalidateProject(bb, projectId);
      invalidateSessions(bb, saved.affectedSessionIds);
      return saved.document;
    },

    setCollapsedHeadings({ projectId, collapsedHeadingKeys }) {
      const savedKeys = store.setCollapsedHeadingKeys(
        projectId,
        collapsedHeadingKeys,
      );
      invalidateProject(bb, projectId);
      return { collapsedHeadingKeys: savedKeys };
    },

    async spawnSessionForSentence({ projectId, prompt }) {
      const now = Date.now();
      const firstLine =
        prompt
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .find((line) => line.length > 0) ?? prompt;
      const title = firstLine.replace(/\s+/gu, " ").trim().slice(0, 120);
      try {
        const createdThread = await bb.sdk.threads.spawn({
          projectId,
          title,
          prompt,
          environment: { type: "project-default" },
        });
        return {
          threadId: createdThread.id,
          createdAt: createdThread.createdAt ?? now,
          spawnError: null,
        };
      } catch (error) {
        const message = errorMessage(error);
        bb.log.warn(
          `Could not spawn thread for prompt in ${projectId}: ${message}`,
        );
        return {
          threadId: null,
          createdAt: now,
          spawnError: message,
        };
      }
    },

    async syncThreadsIntoDocument({ projectId }) {
      const result = await syncProjectThreadsIntoDoc(bb, store, projectId);
      if (result.addedCount > 0) {
        invalidateProject(bb, projectId);
      }
      return result;
    },

    getThreadBacklink({ threadId }) {
      return { backlink: store.getThreadBacklink(threadId) };
    },
  };
}

export default function projectChroniclePlugin(bb: BbPluginApi): void {
  const store = createChronicleStore(bb);
  bb.rpc.register(chronicleRpcContract, createChronicleRpcHandlers(bb, store));

  bb.events.on("thread.created", ({ thread }) => {
    relinkHandoffInDoc(bb, store, thread);
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    const projectId = store.deleteBacklink(thread.id);
    if (projectId) {
      invalidateProject(bb, projectId);
      invalidateSessions(bb, [thread.id]);
    }
  });
}
