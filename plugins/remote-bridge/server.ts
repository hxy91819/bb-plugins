import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ALL_SCOPES,
  createTokenStore,
  scopeSchema,
  type BridgeScope,
} from "./src/auth.js";
import { openBridgeDatabase } from "./src/db.js";
import { createEventBus } from "./src/events.js";
import {
  errorResponse,
  jsonResponse,
  parseCsvList,
  parseJsonBody,
} from "./src/http-utils.js";
import { registerEventRoutes } from "./src/routes/events.js";
import { createFileStaging } from "./src/routes/files.js";
import { registerThreadRoutes } from "./src/routes/threads.js";
import { createWebhookDispatcher } from "./src/webhook.js";

const PLUGIN_VERSION = "0.1.0";

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(scopeSchema).min(1),
});

const tokenIdSchema = z.object({
  id: z.string().trim().min(1),
});

function parseCliFlag(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) return undefined;
  return argv[index + 1];
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    adminToken: {
      type: "string",
      label: "Bootstrap Admin Token",
      description:
        "Optional secret token with full admin scope for bootstrapping scoped tokens over HTTP.",
      default: "",
      secret: true,
    },
    allowedProjectIds: {
      type: "string",
      label: "Allowed Project IDs",
      description:
        "Optional comma-separated allowlist of BB project IDs accessible via Remote Bridge (empty allows all).",
      default: "",
    },
    maxUploadBytes: {
      type: "number",
      label: "Max Upload Size (bytes)",
      description: "Maximum size for a single uploaded file (default 50 MiB).",
      default: 50 * 1024 * 1024,
    },
    fileTtlSeconds: {
      type: "number",
      label: "Staged File TTL (seconds)",
      description:
        "Retention period for uploaded files before expiration (default 24h).",
      default: 24 * 60 * 60,
    },
    eventRetentionCount: {
      type: "number",
      label: "Retained Event Count",
      description: "Maximum number of cursor events kept in SQLite.",
      default: 5000,
    },
    webhookAllowlist: {
      type: "string",
      label: "Webhook Origin Allowlist",
      description:
        "Comma-separated allowed webhook origins/hosts (e.g. https://hooks.example.com). Empty disables outbound webhooks.",
      default: "",
    },
  });

  const db = openBridgeDatabase(bb);
  const tokens = createTokenStore(db, async () => {
    const current = await settings.get();
    return current.adminToken ?? "";
  });

  const getAllowedProjectIds = async () =>
    parseCsvList((await settings.get()).allowedProjectIds);

  const eventBus = createEventBus({
    bb,
    db,
    getRetentionCount: async () =>
      (await settings.get()).eventRetentionCount ?? 5000,
    getAllowedProjectIds,
  });

  const webhooks = createWebhookDispatcher({
    db,
    eventBus,
    getWebhookAllowlist: async () =>
      (await settings.get()).webhookAllowlist ?? "",
  });

  const fileStaging = createFileStaging({
    bb,
    db,
    tokens,
    getAllowedProjectIds,
    getMaxUploadBytes: async () =>
      (await settings.get()).maxUploadBytes ?? 50 * 1024 * 1024,
    getFileTtlSeconds: async () =>
      (await settings.get()).fileTtlSeconds ?? 24 * 60 * 60,
  });

  bb.http.route(
    "GET",
    "/v1/health",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      return jsonResponse({
        ok: true,
        plugin: bb.pluginId,
        version: PLUGIN_VERSION,
        tokenId: auth.principal.tokenId,
        scopes: auth.principal.scopes,
        latestCursor: eventBus.getLatestCursor(),
      });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/tokens",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      return jsonResponse({ ok: true, tokens: tokens.listTokens() });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/tokens",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        createTokenSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const created = tokens.createToken(parsed.data);
      return jsonResponse(created, 201);
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/tokens/rotate",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        tokenIdSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const rotated = tokens.rotateToken(parsed.data.id);
      if (!rotated) {
        return errorResponse(
          404,
          "not_found",
          "Token not found or already revoked",
        );
      }
      return jsonResponse({
        ok: true,
        revokedId: parsed.data.id,
        ...rotated,
      });
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/tokens/revoke",
    async (context) => {
      const auth = await tokens.requireAuth(context, "admin");
      if (!auth.ok) return auth.response;
      const parsed = await parseJsonBody(context, (raw) =>
        tokenIdSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const revoked = tokens.revokeToken(parsed.data.id);
      if (!revoked) {
        return errorResponse(
          404,
          "not_found",
          "Token not found or already revoked",
        );
      }
      return jsonResponse({ ok: true, id: parsed.data.id, revoked: true });
    },
    { auth: "none" },
  );

  registerThreadRoutes({
    bb,
    tokens,
    getAllowedProjectIds,
    readStagedFile: fileStaging.readStagedFile,
    onThreadOriginTag: eventBus.setThreadOriginTag,
  });

  const eventRoutes = registerEventRoutes({
    bb,
    tokens,
    eventBus,
    webhooks,
    getAllowedProjectIds,
  });

  bb.background.service("remote-bridge-lifecycle", {
    start(signal) {
      return new Promise<void>((resolve) => {
        const cleanup = () => {
          clearInterval(pruneTimer);
          eventRoutes.dispose();
          webhooks.dispose();
          resolve();
        };
        const pruneTimer = setInterval(() => {
          void fileStaging.pruneExpiredFiles();
        }, 5 * 60 * 1000);
        pruneTimer.unref?.();
        if (signal.aborted) {
          cleanup();
          return;
        }
        signal.addEventListener("abort", cleanup, { once: true });
      });
    },
  });

  bb.cli.register({
    name: "remote-bridge",
    summary: "Manage Remote Bridge tokens and status",
    commands: [
      {
        name: "token",
        summary: "Create, list, rotate, or revoke scoped Remote Bridge bearer tokens",
        usage:
          "bb remote-bridge token <create|list|rotate|revoke> [--name <name>] [--scopes <csv>] [--json]",
      },
    ],
    run(argv) {
      const asJson = argv.includes("--json");
      const [group, action, ...rest] = argv;
      if (group === "token" && action === "create") {
        const name = parseCliFlag(rest, "--name") ?? "remote-client";
        const scopesRaw = parseCliFlag(rest, "--scopes");
        const scopeStrings = scopesRaw
          ? parseCsvList(scopesRaw)
          : [
              "threads:read",
              "threads:write",
              "files:read",
              "files:write",
              "events:read",
            ];
        const parsedScopes = z.array(scopeSchema).min(1).safeParse(scopeStrings);
        if (!parsedScopes.success) {
          return {
            exitCode: 1,
            stderr: `Invalid scopes. Allowed: ${ALL_SCOPES.join(", ")}\n`,
          };
        }
        const created = tokens.createToken({
          name,
          scopes: parsedScopes.data as BridgeScope[],
        });
        return {
          exitCode: 0,
          stdout: asJson
            ? `${JSON.stringify(created)}\n`
            : `Created token ${created.id} (${created.name})\nScopes: ${created.scopes.join(", ")}\nToken (shown once): ${created.token}\n`,
        };
      }
      if (group === "token" && action === "list") {
        const list = tokens.listTokens();
        return {
          exitCode: 0,
          stdout: asJson
            ? `${JSON.stringify({ ok: true, tokens: list })}\n`
            : `${list.map((t) => `${t.id}\t${t.name}\t${t.scopes.join(",")}\t${t.revokedAt ? "revoked" : "active"}`).join("\n")}\n`,
        };
      }
      if (group === "token" && action === "rotate") {
        const targetId = rest.find((arg) => !arg.startsWith("-"));
        if (!targetId) {
          return {
            exitCode: 1,
            stderr: "Usage: bb remote-bridge token rotate <token-id>\n",
          };
        }
        const rotated = tokens.rotateToken(targetId);
        if (!rotated) {
          return {
            exitCode: 1,
            stderr: `Token not found or already revoked: ${targetId}\n`,
          };
        }
        return {
          exitCode: 0,
          stdout: asJson
            ? `${JSON.stringify({ ok: true, revokedId: targetId, ...rotated })}\n`
            : `Rotated ${targetId} -> ${rotated.id} (${rotated.name})\nToken (shown once): ${rotated.token}\n`,
        };
      }
      if (group === "token" && action === "revoke") {
        const targetId = rest.find((arg) => !arg.startsWith("-"));
        if (!targetId) {
          return {
            exitCode: 1,
            stderr: "Usage: bb remote-bridge token revoke <token-id>\n",
          };
        }
        const revoked = tokens.revokeToken(targetId);
        if (!revoked) {
          return {
            exitCode: 1,
            stderr: `Token not found or already revoked: ${targetId}\n`,
          };
        }
        return {
          exitCode: 0,
          stdout: asJson
            ? `${JSON.stringify({ ok: true, id: targetId, revoked: true })}\n`
            : `Revoked token ${targetId}\n`,
        };
      }
      return {
        exitCode: 1,
        stderr:
          "Usage: bb remote-bridge token <create|list|rotate|revoke> [options]\n",
      };
    },
  });
}
