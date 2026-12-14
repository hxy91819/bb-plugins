import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TokenStore } from "../auth.js";
import {
  matchesEventFilter,
  type BridgeEvent,
  type EventBus,
  type EventFilter,
} from "../events.js";
import {
  errorResponse,
  jsonResponse,
  parseCsvList,
  parseJsonBody,
} from "../http-utils.js";
import { webhookTemplateSchema, type WebhookDispatcher } from "../webhook.js";

const createSubscriptionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().url(),
  events: z.array(z.string().trim().min(1)).min(1),
  threadId: z.string().trim().min(1).optional(),
  template: webhookTemplateSchema.default("generic"),
  headers: z.record(z.string(), z.string()).optional(),
  authHeaderName: z.string().trim().min(1).max(120).optional(),
  authHeaderValue: z.string().min(1).max(1024).optional(),
  secret: z.string().min(8).max(256).optional(),
  hmacSecret: z.string().min(8).max(256).optional(),
});

const deleteSubscriptionSchema = z.object({
  id: z.string().trim().min(1),
});

function parseCursor(raw: string | undefined | null): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseLimit(raw: string | undefined, fallback = 50): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(200, parsed);
}

function parseWaitSeconds(raw: string | undefined): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(25, parsed);
}

function formatSseFrame(event: BridgeEvent): string {
  return `id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function registerEventRoutes(deps: {
  bb: BbPluginApi;
  tokens: TokenStore;
  eventBus: EventBus;
  webhooks: WebhookDispatcher;
  getAllowedProjectIds: () => Promise<string[]>;
}) {
  const { bb, tokens, eventBus, webhooks, getAllowedProjectIds } = deps;
  const cleanups = new Set<() => void>();

  async function buildFilter(
    typesRaw: string | null | undefined,
    threadIdRaw: string | null | undefined,
    onlyOwnedRaw: string | null | undefined,
    principal: { tokenId: string; name: string },
  ): Promise<EventFilter> {
    const types = parseCsvList(typesRaw);
    const threadId = threadIdRaw?.trim() || undefined;
    const allowedProjectIds = await getAllowedProjectIds();
    const onlyOwned = onlyOwnedRaw === "1" || onlyOwnedRaw === "true";
    return {
      ...(types.length > 0 ? { types } : {}),
      ...(threadId ? { threadId } : {}),
      ...(allowedProjectIds.length > 0 ? { allowedProjectIds } : {}),
      onlyOwned,
      viewerTokenId: principal.tokenId,
      viewerTokenName: principal.name,
      isThreadOwned: eventBus.isThreadOwnedBy,
    };
  }

  function subscribeWithReplay(
    after: number,
    filter: EventFilter,
    emit: (event: BridgeEvent) => void,
  ): () => void {
    let lastSent = after;
    const deliver = (event: BridgeEvent) => {
      if (event.cursor > lastSent && matchesEventFilter(event, filter)) {
        lastSent = event.cursor;
        emit(event);
      }
    };
    for (const event of eventBus.listAfter(after, filter, 500)) {
      deliver(event);
    }
    return eventBus.subscribe(deliver);
  }

  bb.http.route(
    "GET",
    "/v1/events/poll",
    async (context) => {
      const auth = await tokens.requireAuth(context, "events:read");
      if (!auth.ok) return auth.response;

      const after = parseCursor(context.req.query("after"));
      const limit = parseLimit(context.req.query("limit"));
      const waitSeconds = parseWaitSeconds(context.req.query("wait"));
      const filter = await buildFilter(
        context.req.query("types"),
        context.req.query("threadId"),
        context.req.query("onlyOwned"),
        auth.principal,
      );

      let events = eventBus.listAfter(after, filter, limit);
      if (events.length === 0 && waitSeconds > 0) {
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            unsubscribe();
            context.req.raw.signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, waitSeconds * 1000);
          timer.unref?.();
          const unsubscribe = eventBus.subscribe((incoming) => {
            if (incoming.cursor > after && matchesEventFilter(incoming, filter)) {
              finish();
            }
          });
          context.req.raw.signal.addEventListener("abort", finish, { once: true });
        });
        events = eventBus.listAfter(after, filter, limit);
      }

      const latestCursor = eventBus.getLatestCursor();
      const nextCursor =
        events.length > 0 ? events[events.length - 1].cursor : after;
      return jsonResponse({
        ok: true,
        events,
        nextCursor,
        latestCursor,
      });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/events/stream",
    async (context) => {
      const auth = await tokens.requireAuth(context, "events:read");
      if (!auth.ok) return auth.response;

      const after = parseCursor(
        context.req.header("last-event-id") ?? context.req.query("after"),
      );
      const filter = await buildFilter(
        context.req.query("types"),
        context.req.query("threadId"),
        context.req.query("onlyOwned"),
        auth.principal,
      );

      const encoder = new TextEncoder();
      let teardown: (() => void) | null = null;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          let unsubscribe: (() => void) | null = null;

          const safeEnqueue = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              closeStream();
            }
          };

          const closeStream = () => {
            if (closed) return;
            closed = true;
            clearInterval(keepalive);
            unsubscribe?.();
            unsubscribe = null;
            context.req.raw.signal.removeEventListener("abort", closeStream);
            if (teardown) cleanups.delete(teardown);
            try {
              controller.close();
            } catch {
              // Already closed
            }
          };

          teardown = closeStream;
          cleanups.add(closeStream);

          safeEnqueue(
            `event: connected\ndata: ${JSON.stringify({
              ok: true,
              latestCursor: eventBus.getLatestCursor(),
              after,
            })}\n\n`,
          );

          unsubscribe = subscribeWithReplay(after, filter, (event) => {
            safeEnqueue(formatSseFrame(event));
          });

          const keepalive = setInterval(() => {
            safeEnqueue(": keepalive\n\n");
          }, 15_000);
          keepalive.unref?.();

          context.req.raw.signal.addEventListener("abort", closeStream, {
            once: true,
          });
        },
        cancel() {
          teardown?.();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-store",
          "x-accel-buffering": "no",
        },
      });
    },
    { auth: "none" },
  );

  bb.http.experimental_websocket(
    "/v1/events/ws",
    ({ request, url }) => {
      let unsubscribe: (() => void) | null = null;
      return {
        async onOpen(socket) {
          const auth = await tokens.authenticateRequest(request);
          if (!auth.ok || !tokens.hasScope(auth.principal, "events:read")) {
            socket.close(4401, "Unauthorized");
            return;
          }
          const after = parseCursor(url.searchParams.get("after"));
          const filter = await buildFilter(
            url.searchParams.get("types"),
            url.searchParams.get("threadId"),
            url.searchParams.get("onlyOwned"),
            auth.principal,
          );
          socket.send(
            JSON.stringify({
              type: "connected",
              latestCursor: eventBus.getLatestCursor(),
              after,
            }),
          );
          unsubscribe = subscribeWithReplay(after, filter, (event) => {
            socket.send(JSON.stringify({ type: "event", event }));
          });
        },
        onClose() {
          unsubscribe?.();
          unsubscribe = null;
        },
      };
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/subscriptions",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      return jsonResponse({
        ok: true,
        subscriptions: webhooks.listSubscriptions(),
      });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/subscriptions",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        createSubscriptionSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const data = parsed.data;
      const mergedHeaders: Record<string, string> = { ...(data.headers ?? {}) };
      if (data.authHeaderName && data.authHeaderValue) {
        mergedHeaders[data.authHeaderName] = data.authHeaderValue;
      }
      const result = await webhooks.createSubscription({
        name: data.name,
        url: data.url,
        events: data.events,
        threadId: data.threadId,
        template: data.template,
        headers: mergedHeaders,
        hmacSecret: data.secret ?? data.hmacSecret,
      });
      if (!result.ok) {
        return errorResponse(403, "webhook_forbidden", result.reason);
      }
      return jsonResponse(result.subscription, 201);
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/subscriptions/delete",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        deleteSubscriptionSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const deleted = webhooks.deleteSubscription(parsed.data.id);
      if (!deleted) {
        return errorResponse(404, "not_found", "Subscription not found");
      }
      return jsonResponse({ ok: true, id: parsed.data.id, deleted: true });
    },
    { auth: "none" },
  );

  return {
    dispose() {
      for (const cleanup of [...cleanups]) {
        cleanup();
      }
      cleanups.clear();
    },
  };
}
