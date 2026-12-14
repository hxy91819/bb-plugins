import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TokenStore } from "../auth.js";
import {
  errorResponse,
  jsonResponse,
  parseCsvList,
  parseJsonBody,
} from "../http-utils.js";

export interface StagedFileAttachment {
  id: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ThreadRoutesDeps {
  bb: BbPluginApi;
  tokens: TokenStore;
  getAllowedProjectIds: () => Promise<string[]>;
  readStagedFile?: (fileId: string) => Promise<StagedFileAttachment | null>;
}

const spawnSchema = z.object({
  projectId: z.string().trim().min(1),
  prompt: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  providerId: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  reasoningLevel: z.string().trim().min(1).optional(),
  permissionMode: z.enum(["accept-edits", "auto", "full"]).optional(),
  fileIds: z.array(z.string().trim().min(1)).max(20).optional(),
  originTag: z.string().trim().min(1).max(120).optional(),
});

const sendSchema = z.object({
  threadId: z.string().trim().min(1),
  message: z.string().min(1),
  mode: z
    .enum(["auto", "queue-if-active", "steer-if-active", "start", "steer"])
    .optional(),
  fileIds: z.array(z.string().trim().min(1)).max(20).optional(),
  originTag: z.string().trim().min(1).max(120).optional(),
});

const stopSchema = z.object({
  threadId: z.string().trim().min(1),
});

const respondInteractionSchema = z.object({
  threadId: z.string().trim().min(1),
  interactionId: z.string().trim().min(1),
  value: z.unknown(),
});

function isProjectAllowed(allowed: string[], projectId: string): boolean {
  if (allowed.length === 0) return true;
  return allowed.includes(projectId);
}

function parseOptionalInt(
  raw: string | undefined,
  min: number,
  max: number,
): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(min, Math.min(max, parsed));
}

function parseBoolParam(raw: string | undefined): boolean {
  return raw === "1" || raw === "true";
}

type PromptInputBlock =
  | { type: "text"; text: string; mentions: [] }
  | {
      type: "localFile";
      path: string;
      name?: string;
      mimeType?: string;
      sizeBytes?: number;
      sourceProjectId?: string;
    }
  | {
      type: "localImage";
      path: string;
      sourceProjectId?: string;
    };

async function buildInputWithAttachments(
  bb: BbPluginApi,
  projectId: string,
  text: string,
  fileIds: string[] | undefined,
  readStagedFile?: (fileId: string) => Promise<StagedFileAttachment | null>,
): Promise<{ ok: true; blocks: PromptInputBlock[] } | { ok: false; response: Response }> {
  const blocks: PromptInputBlock[] = [{ type: "text", text, mentions: [] }];
  if (!fileIds || fileIds.length === 0) {
    return { ok: true, blocks };
  }
  if (!readStagedFile) {
    return {
      ok: false,
      response: errorResponse(500, "files_unavailable", "File staging is not initialized"),
    };
  }
  for (const fileId of fileIds) {
    const staged = await readStagedFile(fileId);
    if (!staged) {
      return {
        ok: false,
        response: errorResponse(404, "file_not_found", `Staged file not found or expired: ${fileId}`),
      };
    }
    const uploaded = await bb.sdk.projects.attachments.upload({
      projectId,
      clientFile: staged.bytes,
      filename: staged.filename,
      mimeType: staged.mimeType,
    });
    if (uploaded.type === "localImage") {
      blocks.push({
        type: "localImage",
        path: uploaded.path,
        sourceProjectId: uploaded.sourceProjectId ?? projectId,
      });
    } else {
      blocks.push({
        type: "localFile",
        path: uploaded.path,
        name: uploaded.name,
        mimeType: uploaded.mimeType ?? staged.mimeType,
        sizeBytes: uploaded.sizeBytes,
        sourceProjectId: uploaded.sourceProjectId ?? projectId,
      });
    }
  }
  return { ok: true, blocks };
}

export function registerThreadRoutes(deps: ThreadRoutesDeps): void {
  const { bb, tokens, getAllowedProjectIds, readStagedFile } = deps;

  async function requireAllowedThread(threadId: string) {
    const allowed = await getAllowedProjectIds();
    const thread = await bb.sdk.threads.get({ threadId });
    if (!isProjectAllowed(allowed, thread.projectId)) {
      return {
        ok: false as const,
        response: errorResponse(
          403,
          "project_forbidden",
          `Project ${thread.projectId} is not in allowedProjectIds`,
        ),
      };
    }
    return { ok: true as const, thread };
  }

  bb.http.route(
    "GET",
    "/v1/projects",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const includePersonal = parseBoolParam(context.req.query("includePersonal"));
      const allowed = await getAllowedProjectIds();
      const allProjects = await bb.sdk.projects.list(
        includePersonal ? { includePersonal: true } : undefined,
      );
      const projects = allProjects.filter((project) =>
        isProjectAllowed(allowed, project.id),
      );
      return jsonResponse({ ok: true, projects });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/threads",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const projectId = context.req.query("projectId")?.trim() || undefined;
      const allowed = await getAllowedProjectIds();
      if (projectId && !isProjectAllowed(allowed, projectId)) {
        return errorResponse(
          403,
          "project_forbidden",
          `Project ${projectId} is not in allowedProjectIds`,
        );
      }
      const limit = parseOptionalInt(context.req.query("limit"), 1, 200);
      const offset = parseOptionalInt(context.req.query("offset"), 0, 100_000);
      const archived = context.req.query("archived")
        ? parseBoolParam(context.req.query("archived"))
        : undefined;
      const includeHidden = parseBoolParam(context.req.query("includeHidden"));
      const allThreads = await bb.sdk.threads.list({
        ...(projectId ? { projectId } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(archived !== undefined ? { archived } : {}),
        ...(includeHidden ? { includeHidden: true } : {}),
      });
      const threads = allThreads.filter((thread) =>
        isProjectAllowed(allowed, thread.projectId),
      );
      return jsonResponse({ ok: true, threads });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/thread",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const threadId = context.req.query("id")?.trim();
      if (!threadId) {
        return errorResponse(400, "missing_id", "Query parameter 'id' is required");
      }
      const checked = await requireAllowedThread(threadId);
      if (!checked.ok) return checked.response;
      const includeTimeline = parseBoolParam(context.req.query("includeTimeline"));
      let timeline: unknown = undefined;
      if (includeTimeline) {
        const timelineLimit = parseOptionalInt(
          context.req.query("timelineLimit"),
          1,
          200,
        );
        timeline = await bb.sdk.threads.timeline({
          threadId,
          ...(timelineLimit !== undefined ? { limit: timelineLimit } : {}),
        });
      }
      return jsonResponse({
        ok: true,
        thread: checked.thread,
        ...(timeline !== undefined ? { timeline } : {}),
      });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/thread/output",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const threadId = context.req.query("id")?.trim();
      if (!threadId) {
        return errorResponse(400, "missing_id", "Query parameter 'id' is required");
      }
      const checked = await requireAllowedThread(threadId);
      if (!checked.ok) return checked.response;
      const output = await bb.sdk.threads.output({ threadId });
      return jsonResponse({ ok: true, threadId, output });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/threads/spawn",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:write");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) => spawnSchema.parse(raw));
      if (!parsed.ok) return parsed.response;
      const data = parsed.data;
      const allowed = await getAllowedProjectIds();
      if (!isProjectAllowed(allowed, data.projectId)) {
        return errorResponse(
          403,
          "project_forbidden",
          `Project ${data.projectId} is not in allowedProjectIds`,
        );
      }

      const pluginMetadata = data.originTag
        ? { originTag: data.originTag }
        : undefined;

      if (data.fileIds && data.fileIds.length > 0) {
        const built = await buildInputWithAttachments(
          bb,
          data.projectId,
          data.prompt,
          data.fileIds,
          readStagedFile,
        );
        if (!built.ok) return built.response;
        const thread = await bb.sdk.threads.spawn({
          projectId: data.projectId,
          environment: { type: "project-default" },
          input: built.blocks,
          ...(data.title ? { title: data.title } : {}),
          ...(data.providerId ? { providerId: data.providerId } : {}),
          ...(data.model ? { model: data.model } : {}),
          ...(data.reasoningLevel ? { reasoningLevel: data.reasoningLevel } : {}),
          ...(data.permissionMode ? { permissionMode: data.permissionMode } : {}),
          ...(pluginMetadata ? { pluginMetadata } : {}),
        });
        return jsonResponse({ ok: true, thread }, 201);
      }

      const thread = await bb.sdk.threads.spawn({
        projectId: data.projectId,
        environment: { type: "project-default" },
        prompt: data.prompt,
        ...(data.title ? { title: data.title } : {}),
        ...(data.providerId ? { providerId: data.providerId } : {}),
        ...(data.model ? { model: data.model } : {}),
        ...(data.reasoningLevel ? { reasoningLevel: data.reasoningLevel } : {}),
        ...(data.permissionMode ? { permissionMode: data.permissionMode } : {}),
        ...(pluginMetadata ? { pluginMetadata } : {}),
      });
      return jsonResponse({ ok: true, thread }, 201);
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/thread/send",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:write");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) => sendSchema.parse(raw));
      if (!parsed.ok) return parsed.response;
      const data = parsed.data;
      const checked = await requireAllowedThread(data.threadId);
      if (!checked.ok) return checked.response;
      const built = await buildInputWithAttachments(
        bb,
        checked.thread.projectId,
        data.message,
        data.fileIds,
        readStagedFile,
      );
      if (!built.ok) return built.response;
      const result = await bb.sdk.threads.send({
        threadId: data.threadId,
        mode: data.mode ?? "auto",
        input: built.blocks,
      });
      return jsonResponse({ ok: true, result });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/thread/stop",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:write");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) => stopSchema.parse(raw));
      if (!parsed.ok) return parsed.response;
      const checked = await requireAllowedThread(parsed.data.threadId);
      if (!checked.ok) return checked.response;
      const result = await bb.sdk.threads.stop({ threadId: parsed.data.threadId });
      return jsonResponse({ ok: true, result });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/thread/interactions",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const threadId = context.req.query("threadId")?.trim();
      if (!threadId) {
        return errorResponse(
          400,
          "missing_thread_id",
          "Query parameter 'threadId' is required",
        );
      }
      const checked = await requireAllowedThread(threadId);
      if (!checked.ok) return checked.response;
      const interactions = await bb.sdk.threads.interactions.list({ threadId });
      return jsonResponse({ ok: true, threadId, interactions });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/interaction/respond",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:write");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        respondInteractionSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const checked = await requireAllowedThread(parsed.data.threadId);
      if (!checked.ok) return checked.response;
      const result = await bb.sdk.threads.interactions.respond({
        threadId: parsed.data.threadId,
        interactionId: parsed.data.interactionId,
        value: parsed.data.value as JsonValue,
      });
      return jsonResponse({ ok: true, result });
    },
    { auth: "none" },
  );
}

export function getAllowedProjectIdsList(raw: string | undefined): string[] {
  return parseCsvList(raw);
}
