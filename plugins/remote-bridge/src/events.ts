import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BridgeDatabase } from "./db.js";

export interface BridgeEvent {
  cursor: number;
  type: string;
  threadId: string | null;
  projectId: string | null;
  originTag: string | null;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

interface EventDbRow {
  cursor: number;
  event_type: string;
  thread_id: string | null;
  project_id: string | null;
  origin_tag: string | null;
  payload_json: string;
  created_at: number;
}

export interface EventFilter {
  types?: string[];
  threadId?: string;
  allowedProjectIds?: string[];
  onlyOwned?: boolean;
  viewerTokenId?: string;
  viewerTokenName?: string;
  isThreadOwned?: (threadId: string, tokenId: string) => boolean;
}

export function matchesEventFilter(
  event: BridgeEvent,
  filter: EventFilter,
): boolean {
  if (event.type === "custom.notify") {
    const target =
      typeof event.payload.target === "string" &&
      event.payload.target.trim().length > 0
        ? event.payload.target.trim()
        : null;
    if (
      target &&
      filter.viewerTokenId &&
      target !== filter.viewerTokenId &&
      target !== filter.viewerTokenName
    ) {
      return false;
    }
  } else {
    if (
      filter.allowedProjectIds &&
      filter.allowedProjectIds.length > 0 &&
      (!event.projectId || !filter.allowedProjectIds.includes(event.projectId))
    ) {
      return false;
    }
    if (filter.onlyOwned) {
      if (
        !event.threadId ||
        !filter.viewerTokenId ||
        !filter.isThreadOwned ||
        !filter.isThreadOwned(event.threadId, filter.viewerTokenId)
      ) {
        return false;
      }
    }
  }

  if (filter.threadId && event.threadId !== filter.threadId) {
    return false;
  }
  if (
    filter.types &&
    filter.types.length > 0 &&
    !filter.types.includes("*") &&
    !filter.types.includes(event.type)
  ) {
    return false;
  }
  return true;
}

function summarizeEvent(
  eventType: string,
  threadTitle: string | null | undefined,
  threadId: string | null,
  detail?: string | null,
): string {
  const label = threadTitle?.trim() || threadId || "thread";
  const snippet = detail?.trim()
    ? ` — ${detail.trim().replace(/\s+/g, " ").slice(0, 240)}`
    : "";
  return `[${eventType}] ${label}${snippet}`;
}

interface ThreadLike {
  id: string;
  projectId: string;
  title: string | null;
  status: string;
  originPluginId: string | null;
}

export function createEventBus(deps: {
  bb: BbPluginApi;
  db: BridgeDatabase;
  getRetentionCount: () => Promise<number>;
  getAllowedProjectIds: () => Promise<string[]>;
}) {
  const { bb, db, getRetentionCount, getAllowedProjectIds } = deps;
  const listeners = new Set<(event: BridgeEvent) => void>();
  const threadOriginTags = new Map<string, string>();

  const insertStmt = db.prepare(
    `INSERT INTO events (event_type, thread_id, project_id, origin_tag, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const queryAfterStmt = db.prepare(
    `SELECT cursor, event_type, thread_id, project_id, origin_tag, payload_json, created_at
     FROM events
     WHERE cursor > ?
     ORDER BY cursor ASC
     LIMIT ?`,
  );
  const latestCursorStmt = db.prepare(
    `SELECT COALESCE(MAX(cursor), 0) AS latest FROM events`,
  );
  const pruneStmt = db.prepare(
    `DELETE FROM events WHERE cursor <= (
       SELECT COALESCE(MAX(cursor), 0) - ? FROM events
     )`,
  );
  const upsertOwnedStmt = db.prepare(
    `INSERT INTO owned_threads (thread_id, token_id, origin_tag, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(thread_id, token_id) DO UPDATE SET
       origin_tag = COALESCE(excluded.origin_tag, owned_threads.origin_tag)`,
  );
  const checkOwnedStmt = db.prepare(
    `SELECT 1 AS found FROM owned_threads WHERE thread_id = ? AND token_id = ?`,
  );
  const findOriginTagStmt = db.prepare(
    `SELECT origin_tag FROM owned_threads WHERE thread_id = ? AND origin_tag IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
  );

  function setThreadOriginTag(threadId: string, originTag: string): void {
    threadOriginTags.set(threadId, originTag);
    if (threadOriginTags.size > 2000) {
      const oldestKey = threadOriginTags.keys().next().value;
      if (oldestKey) threadOriginTags.delete(oldestKey);
    }
  }

  function recordOwnedThread(
    threadId: string,
    tokenId: string,
    originTag?: string,
  ): void {
    if (originTag) {
      setThreadOriginTag(threadId, originTag);
    }
    upsertOwnedStmt.run(threadId, tokenId, originTag ?? null, Date.now());
  }

  function isThreadOwnedBy(threadId: string, tokenId: string): boolean {
    return checkOwnedStmt.get(threadId, tokenId) !== undefined;
  }

  function rowToEvent(row: EventDbRow): BridgeEvent {
    const parsed = JSON.parse(row.payload_json) as {
      summary?: string;
      data?: Record<string, unknown>;
    };
    return {
      cursor: row.cursor,
      type: row.event_type,
      threadId: row.thread_id,
      projectId: row.project_id,
      originTag: row.origin_tag,
      summary: parsed.summary ?? `[${row.event_type}] ${row.thread_id ?? ""}`.trim(),
      payload: parsed.data ?? {},
      createdAt: row.created_at,
    };
  }

  function getLatestCursor(): number {
    return (latestCursorStmt.get() as { latest: number }).latest;
  }

  function listAfter(
    afterCursor: number,
    filter: EventFilter,
    limit: number,
  ): BridgeEvent[] {
    const effectiveFilter: EventFilter = {
      ...filter,
      isThreadOwned: filter.isThreadOwned ?? isThreadOwnedBy,
    };
    const fetchLimit = Math.min(2000, Math.max(limit * 4, 200));
    const collected: BridgeEvent[] = [];
    let cursor = afterCursor;
    while (collected.length < limit) {
      const rows = queryAfterStmt.all(cursor, fetchLimit) as EventDbRow[];
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = row.cursor;
        const event = rowToEvent(row);
        if (matchesEventFilter(event, effectiveFilter)) {
          collected.push(event);
          if (collected.length >= limit) break;
        }
      }
      if (rows.length < fetchLimit) break;
    }
    return collected;
  }

  async function recordEvent(input: {
    type: string;
    threadId: string | null;
    projectId: string | null;
    originTag?: string | null;
    summary: string;
    payload: Record<string, unknown>;
  }): Promise<BridgeEvent | null> {
    if (input.type !== "custom.notify") {
      const allowed = await getAllowedProjectIds();
      if (
        allowed.length > 0 &&
        (!input.projectId || !allowed.includes(input.projectId))
      ) {
        return null;
      }
    }
    const createdAt = Date.now();
    const stored = JSON.stringify({
      summary: input.summary,
      data: input.payload,
    });
    const info = insertStmt.run(
      input.type,
      input.threadId,
      input.projectId,
      input.originTag ?? null,
      stored,
      createdAt,
    );
    const cursor = Number(info.lastInsertRowid);
    const retention = Math.max(100, await getRetentionCount());
    if (cursor % 100 === 0) {
      pruneStmt.run(retention);
    }
    const event: BridgeEvent = {
      cursor,
      type: input.type,
      threadId: input.threadId,
      projectId: input.projectId,
      originTag: input.originTag ?? null,
      summary: input.summary,
      payload: input.payload,
      createdAt,
    };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures
      }
    }
    return event;
  }

  async function recordThreadEvent(
    type: string,
    thread: ThreadLike,
    detail?: string | null,
    extraPayload?: Record<string, unknown>,
  ): Promise<BridgeEvent | null> {
    const dbOrigin = (
      findOriginTagStmt.get(thread.id) as { origin_tag: string } | undefined
    )?.origin_tag;
    const originTag =
      threadOriginTags.get(thread.id) ?? dbOrigin ?? thread.originPluginId ?? null;
    return recordEvent({
      type,
      threadId: thread.id,
      projectId: thread.projectId,
      originTag,
      summary: summarizeEvent(type, thread.title, thread.id, detail),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
        ...extraPayload,
      },
    });
  }

  function subscribe(listener: (event: BridgeEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  bb.events.on("thread.created", async ({ thread }) => {
    await recordThreadEvent("thread.created", thread);
  });

  bb.events.on("thread.active", async ({ thread }) => {
    await recordThreadEvent("thread.active", thread);
  });

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    await recordThreadEvent("thread.idle", thread, lastAssistantText, {
      lastAssistantText: lastAssistantText ?? null,
    });
  });

  bb.events.on("thread.failed", async ({ thread, error }) => {
    await recordThreadEvent("thread.failed", thread, error, {
      error: error ?? null,
    });
  });

  bb.events.on("interaction.pending", async ({ thread, interaction }) => {
    await recordThreadEvent("interaction.pending", thread, interaction.id, {
      interaction,
    });
  });

  bb.events.on("thread.archived", async ({ thread }) => {
    await recordThreadEvent("thread.archived", thread);
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    await recordThreadEvent("thread.deleted", thread);
    threadOriginTags.delete(thread.id);
  });

  return {
    getLatestCursor,
    listAfter,
    subscribe,
    recordEvent,
    setThreadOriginTag,
    recordOwnedThread,
    isThreadOwnedBy,
  };
}

export type EventBus = ReturnType<typeof createEventBus>;
