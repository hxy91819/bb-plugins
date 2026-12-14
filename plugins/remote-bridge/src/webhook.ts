import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { BridgeDatabase } from "./db.js";
import { matchesEventFilter, type BridgeEvent, type EventBus } from "./events.js";
import { parseCsvList } from "./http-utils.js";

export const webhookTemplateSchema = z.enum([
  "generic",
  "openclaw-wake",
  "openclaw-agent",
]);

export type WebhookTemplate = z.infer<typeof webhookTemplateSchema>;

type DeliveryStatus = "blocked" | "delivered" | "retrying" | "failed";

interface DeliveryUpdate {
  subscriptionId: string;
  eventCursor: number;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
}

export interface WebhookSubscription {
  id: string;
  name: string;
  url: string;
  events: string[];
  threadId: string | null;
  template: WebhookTemplate;
  headers: Record<string, string>;
  hasHmacSecret: boolean;
  enabled: boolean;
  createdAt: number;
}

interface SubscriptionDbRow {
  id: string;
  name: string;
  url: string;
  events_json: string;
  thread_id: string | null;
  template: string;
  headers_json: string;
  hmac_secret: string | null;
  enabled: number;
  created_at: number;
}

export function isWebhookUrlAllowed(
  rawUrl: string,
  allowlistCsv: string | undefined,
): boolean {
  const allowlist = parseCsvList(allowlistCsv);
  if (allowlist.length === 0) return false;
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return false;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return false;
  }
  return allowlist.some((entry) => {
    try {
      const allowedUrl = entry.includes("://")
        ? new URL(entry)
        : new URL(`https://${entry}`);
      if (entry.includes("://")) {
        return target.origin === allowedUrl.origin;
      }
      return target.host === allowedUrl.host || target.hostname === entry;
    } catch {
      return false;
    }
  });
}

function buildWebhookPayload(
  template: WebhookTemplate,
  event: BridgeEvent,
): string {
  if (template === "openclaw-wake") {
    return JSON.stringify({
      text: event.summary,
      mode: "now",
    });
  }
  if (template === "openclaw-agent") {
    return JSON.stringify({
      message: `${event.summary}\n\nEvent payload:\n${JSON.stringify(event)}`,
      name: `BB ${event.type}`,
      wakeMode: "now",
      deliver: true,
    });
  }
  return JSON.stringify({
    source: "bb-remote-bridge",
    event,
  });
}

export function createWebhookDispatcher(deps: {
  db: BridgeDatabase;
  eventBus: EventBus;
  getWebhookAllowlist: () => Promise<string>;
  retryBaseDelayMs?: number;
}) {
  const { db, eventBus, getWebhookAllowlist } = deps;
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 500;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  const insertSubStmt = db.prepare(
    `INSERT INTO subscriptions (id, name, url, events_json, thread_id, template, headers_json, hmac_secret, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  );
  const listSubsStmt = db.prepare(
    `SELECT id, name, url, events_json, thread_id, template, headers_json, hmac_secret, enabled, created_at
     FROM subscriptions ORDER BY created_at DESC`,
  );
  const listEnabledSubsStmt = db.prepare(
    `SELECT id, name, url, events_json, thread_id, template, headers_json, hmac_secret, enabled, created_at
     FROM subscriptions WHERE enabled = 1`,
  );
  const deleteSubStmt = db.prepare(`DELETE FROM subscriptions WHERE id = ?`);
  const upsertDeliveryStmt = db.prepare(
    `INSERT INTO deliveries (subscription_id, event_cursor, status, attempts, next_attempt_at, last_status_code, last_error, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(subscription_id, event_cursor) DO UPDATE SET
       status = excluded.status,
       attempts = excluded.attempts,
       next_attempt_at = excluded.next_attempt_at,
       last_status_code = excluded.last_status_code,
       last_error = excluded.last_error,
       updated_at = excluded.updated_at`,
  );

  function toPublicSubscription(row: SubscriptionDbRow): WebhookSubscription {
    const rawHeaders = JSON.parse(row.headers_json) as Record<string, string>;
    const redactedHeaders: Record<string, string> = {};
    for (const key of Object.keys(rawHeaders)) {
      redactedHeaders[key] = /auth|token|secret|key/i.test(key)
        ? "[redacted]"
        : rawHeaders[key];
    }
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      events: JSON.parse(row.events_json) as string[],
      threadId: row.thread_id,
      template: webhookTemplateSchema.parse(row.template),
      headers: redactedHeaders,
      hasHmacSecret: Boolean(row.hmac_secret),
      enabled: row.enabled === 1,
      createdAt: row.created_at,
    };
  }

  async function createSubscription(input: {
    name: string;
    url: string;
    events: string[];
    threadId?: string;
    template: WebhookTemplate;
    headers?: Record<string, string>;
    hmacSecret?: string;
  }): Promise<
    { ok: true; subscription: WebhookSubscription } | { ok: false; reason: string }
  > {
    const allowlist = await getWebhookAllowlist();
    if (!isWebhookUrlAllowed(input.url, allowlist)) {
      return {
        ok: false,
        reason:
          "Webhook URL is not permitted by webhookAllowlist (configure webhookAllowlist in plugin settings to enable outbound webhooks)",
      };
    }
    const id = `sub_${randomBytes(6).toString("hex")}`;
    const now = Date.now();
    insertSubStmt.run(
      id,
      input.name,
      input.url,
      JSON.stringify(input.events),
      input.threadId ?? null,
      input.template,
      JSON.stringify(input.headers ?? {}),
      input.hmacSecret ?? null,
      now,
    );
    const created = (listSubsStmt.all() as SubscriptionDbRow[]).find(
      (row) => row.id === id,
    );
    if (!created) {
      return { ok: false, reason: "Failed to persist subscription" };
    }
    return { ok: true, subscription: toPublicSubscription(created) };
  }

  function listSubscriptions(): WebhookSubscription[] {
    return (listSubsStmt.all() as SubscriptionDbRow[]).map(toPublicSubscription);
  }

  function deleteSubscription(id: string): boolean {
    return deleteSubStmt.run(id).changes > 0;
  }

  function safeUpsertDelivery(update: DeliveryUpdate): void {
    if (disposed || !db.open) return;
    try {
      upsertDeliveryStmt.run(
        update.subscriptionId,
        update.eventCursor,
        update.status,
        update.attempts,
        update.nextAttemptAt,
        update.lastStatusCode,
        update.lastError,
        Date.now(),
      );
    } catch {
      // Database closed during plugin teardown
    }
  }

  async function deliverAttempt(
    row: SubscriptionDbRow,
    event: BridgeEvent,
    attempt: number,
  ): Promise<void> {
    if (disposed || !db.open) return;
    const allowlist = await getWebhookAllowlist();
    if (disposed || !db.open) return;
    if (!isWebhookUrlAllowed(row.url, allowlist)) {
      safeUpsertDelivery({
        subscriptionId: row.id,
        eventCursor: event.cursor,
        status: "blocked",
        attempts: attempt,
        nextAttemptAt: null,
        lastStatusCode: null,
        lastError: "Blocked by webhookAllowlist",
      });
      return;
    }

    const template = webhookTemplateSchema.parse(row.template);
    const body = buildWebhookPayload(template, event);
    const customHeaders = JSON.parse(row.headers_json) as Record<string, string>;
    const headers: Record<string, string> = {
      ...customHeaders,
      "content-type": "application/json; charset=utf-8",
      "idempotency-key": `remote-bridge-${event.cursor}-${row.id}`,
      "x-bridge-event-cursor": String(event.cursor),
      "x-bridge-event-type": event.type,
    };
    if (row.hmac_secret) {
      const digest = createHmac("sha256", row.hmac_secret)
        .update(body, "utf8")
        .digest("hex");
      headers["x-bridge-signature-256"] = `sha256=${digest}`;
    }

    try {
      const response = await fetch(row.url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        safeUpsertDelivery({
          subscriptionId: row.id,
          eventCursor: event.cursor,
          status: "delivered",
          attempts: attempt,
          nextAttemptAt: null,
          lastStatusCode: response.status,
          lastError: null,
        });
        return;
      }
      const retryable = response.status >= 500 || response.status === 429;
      scheduleRetryOrFail(
        row,
        event,
        attempt,
        retryable,
        response.status,
        `HTTP ${response.status}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      scheduleRetryOrFail(row, event, attempt, true, null, message);
    }
  }

  function scheduleRetryOrFail(
    row: SubscriptionDbRow,
    event: BridgeEvent,
    attempt: number,
    retryable: boolean,
    statusCode: number | null,
    errorMessage: string,
  ): void {
    if (disposed || !db.open) return;
    const maxAttempts = 4;
    if (retryable && attempt < maxAttempts) {
      const delayMs = Math.min(30_000, retryBaseDelayMs * 2 ** (attempt - 1));
      safeUpsertDelivery({
        subscriptionId: row.id,
        eventCursor: event.cursor,
        status: "retrying",
        attempts: attempt,
        nextAttemptAt: Date.now() + delayMs,
        lastStatusCode: statusCode,
        lastError: errorMessage,
      });
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        void deliverAttempt(row, event, attempt + 1);
      }, delayMs);
      timer.unref?.();
      activeTimers.add(timer);
      return;
    }
    safeUpsertDelivery({
      subscriptionId: row.id,
      eventCursor: event.cursor,
      status: "failed",
      attempts: attempt,
      nextAttemptAt: null,
      lastStatusCode: statusCode,
      lastError: errorMessage,
    });
  }

  const unsubscribe = eventBus.subscribe((event) => {
    if (disposed) return;
    let rows: SubscriptionDbRow[];
    try {
      rows = listEnabledSubsStmt.all() as SubscriptionDbRow[];
    } catch {
      return;
    }
    for (const row of rows) {
      const eventsFilter = JSON.parse(row.events_json) as string[];
      if (
        matchesEventFilter(event, {
          types: eventsFilter,
          threadId: row.thread_id ?? undefined,
        })
      ) {
        void deliverAttempt(row, event, 1);
      }
    }
  });

  function dispose(): void {
    disposed = true;
    unsubscribe();
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
  }

  return {
    createSubscription,
    listSubscriptions,
    deleteSubscription,
    dispose,
  };
}

export type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;
