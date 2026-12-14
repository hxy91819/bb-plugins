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
}

export function matchesEventFilter(
  event: BridgeEvent,
  filter: EventFilter,
): boolean {
  if (
    filter.allowedProjectIds &&
    filter.allowedProjectIds.length > 0 &&
    (!event.projectId || !filter.allowedProjectIds.includes(event.projectId))
  ) {
    return false;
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

export function createEventBus(deps: {
  bb: BbPluginApi;
  db: BridgeDatabase;
  getRetentionCount: () => Promise<number>;
  getAllowedProjectIds: () => Promise<string[]>;
}) {
  const { bb, db, getRetentionCount, getAllowedProjectIds } = deps;
  const listeners = new Set<(event: BridgeEvent) => void>();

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
    const fetchLimit = Math.min(2000, Math.max(limit * 4, 200));
    const collected: BridgeEvent[] = [];
    let cursor = afterCursor;
    while (collected.length < limit) {
      const rows = queryAfterStmt.all(cursor, fetchLimit) as EventDbRow[];
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = row.cursor;
        const event = rowToEvent(row);
        if (matchesEventFilter(event, filter)) {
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
    const allowed = await getAllowedProjectIds();
    if (
      allowed.length > 0 &&
      (!input.projectId || !allowed.includes(input.projectId))
    ) {
      return null;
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

  function subscribe(listener: (event: BridgeEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  bb.events.on("thread.created", async ({ thread }) => {
    await recordEvent({
      type: "thread.created",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent("thread.created", thread.title, thread.id),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
      },
    });
  });

  bb.events.on("thread.active", async ({ thread }) => {
    await recordEvent({
      type: "thread.active",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent("thread.active", thread.title, thread.id),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
      },
    });
  });

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    await recordEvent({
      type: "thread.idle",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent(
        "thread.idle",
        thread.title,
        thread.id,
        lastAssistantText,
      ),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
        lastAssistantText: lastAssistantText ?? null,
      },
    });
  });

  bb.events.on("thread.failed", async ({ thread, error }) => {
    await recordEvent({
      type: "thread.failed",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent("thread.failed", thread.title, thread.id, error),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
        error: error ?? null,
      },
    });
  });

  bb.events.on("interaction.pending", async ({ thread, interaction }) => {
    await recordEvent({
      type: "interaction.pending",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent(
        "interaction.pending",
        thread.title,
        thread.id,
        interaction.id,
      ),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        interaction,
      },
    });
  });

  bb.events.on("thread.archived", async ({ thread }) => {
    await recordEvent({
      type: "thread.archived",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent("thread.archived", thread.title, thread.id),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
      },
    });
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    await recordEvent({
      type: "thread.deleted",
      threadId: thread.id,
      projectId: thread.projectId,
      originTag: thread.originPluginId,
      summary: summarizeEvent("thread.deleted", thread.title, thread.id),
      payload: {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        status: thread.status,
      },
    });
  });

  return {
    getLatestCursor,
    listAfter,
    subscribe,
    recordEvent,
  };
}

export type EventBus = ReturnType<typeof createEventBus>;
