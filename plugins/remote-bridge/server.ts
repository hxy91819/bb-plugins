import { readFile } from "node:fs/promises";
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

function parseCliMultiFlag(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === flag) {
      values.push(argv[i + 1]);
      i += 1;
    }
  }
  return values;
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
    dispatchCommand: {
      type: "string",
      label: "Dispatch Router Command",
      description:
        "Optional path to an external BB task dispatcher (e.g. bb-dispatch) for POST /v1/threads/dispatch.",
      default: "",
    },
    dispatchConfig: {
      type: "string",
      label: "Dispatch Router Config Path",
      description:
        "Optional explicit YAML config path forwarded to dispatchCommand via --config.",
      default: "",
    },
    dispatchOnly: {
      type: "boolean",
      label: "Require Dispatch Routing Only",
      description:
        "When enabled, blocks POST /v1/threads/spawn so remote clients cannot invoke arbitrary providers/models and must route via POST /v1/threads/dispatch.",
      default: false,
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

  const getDispatchConfig = async () => {
    const current = await settings.get();
    return {
      command: (current.dispatchCommand ?? "").trim(),
      configPath: (current.dispatchConfig ?? "").trim(),
      dispatchOnly: Boolean(current.dispatchOnly),
    };
  };

  bb.http.route(
    "GET",
    "/v1/health",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:read");
      if (!auth.ok) return auth.response;
      const dispatchCfg = await getDispatchConfig();
      return jsonResponse({
        ok: true,
        plugin: bb.pluginId,
        version: PLUGIN_VERSION,
        tokenId: auth.principal.tokenId,
        scopes: auth.principal.scopes,
        latestCursor: eventBus.getLatestCursor(),
        dispatchEnabled: dispatchCfg.command.length > 0,
        dispatchOnly: dispatchCfg.dispatchOnly,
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
    onThreadOwned: eventBus.recordOwnedThread,
    getDispatchConfig,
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
    summary: "Manage Remote Bridge tokens and push custom notifications to connected remote agents",
    commands: [
      {
        name: "token",
        summary: "Create, list, rotate, or revoke scoped Remote Bridge bearer tokens",
        usage:
          "bb remote-bridge token <create|list|rotate|revoke> [--name <name>] [--scopes <csv>] [--json]",
      },
      {
        name: "notify",
        summary: "Push a custom notification (with optional markdown file or binary attachments) to remote clients",
        usage:
          "bb remote-bridge notify [--title <title>] [--message <text> | --message-file <path>] [--file <path>]... [--thread <id>] [--target <token-name-or-id>] [--json]",
      },
    ],
    async run(argv, ctx) {
      const asJson = argv.includes("--json");
      const [group, action, ...rest] = argv;
      if (group === "notify") {
        const notifyArgs = argv.slice(1);
        const title = parseCliFlag(notifyArgs, "--title") ?? "BB Notification";
        const inlineMessage = parseCliFlag(notifyArgs, "--message");
        const messageFile = parseCliFlag(notifyArgs, "--message-file");
        const threadId =
          parseCliFlag(notifyArgs, "--thread") ?? ctx.threadId ?? null;
        const target = parseCliFlag(notifyArgs, "--target") ?? null;
        const filePaths = parseCliMultiFlag(notifyArgs, "--file");

        let message = inlineMessage ?? "";
        if (messageFile) {
          try {
            message = await readFile(messageFile, "utf8");
          } catch (error) {
            return {
              exitCode: 1,
              stderr: `Failed to read --message-file ${messageFile}: ${error instanceof Error ? error.message : String(error)}\n`,
            };
          }
        }
        if (message.trim().length === 0 && filePaths.length === 0) {
          return {
            exitCode: 1,
            stderr:
              "Usage: bb remote-bridge notify [--title <title>] [--message <text> | --message-file <path>] [--file <path>]...\n",
          };
        }
        if (Buffer.byteLength(message, "utf8") > 256 * 1024) {
          return {
            exitCode: 1,
            stderr:
              "Message exceeds 256 KiB inline limit; attach large content via --file instead.\n",
          };
        }

        const stagedFiles: Array<{
          fileId: string;
          filename: string;
          mimeType: string;
          size: number;
          sha256: string;
        }> = [];
        for (const filePath of filePaths) {
          try {
            const staged = await fileStaging.stageLocalFile(filePath);
            if (!staged.ok) {
              return { exitCode: 1, stderr: `${staged.message}\n` };
            }
            stagedFiles.push({
              fileId: staged.fileId,
              filename: staged.filename,
              mimeType: staged.mimeType,
              size: staged.size,
              sha256: staged.sha256,
            });
          } catch (error) {
            return {
              exitCode: 1,
              stderr: `Failed to stage --file ${filePath}: ${error instanceof Error ? error.message : String(error)}\n`,
            };
          }
        }

        const snippet = message.trim().replace(/\s+/g, " ").slice(0, 240);
        const fileNote =
          stagedFiles.length > 0
            ? ` (${stagedFiles.length} file${stagedFiles.length > 1 ? "s" : ""}: ${stagedFiles.map((f) => f.filename).join(", ")})`
            : "";
        const summary = `[custom.notify] ${title}${snippet ? ` — ${snippet}` : ""}${fileNote}`;

        const event = await eventBus.recordEvent({
          type: "custom.notify",
          threadId,
          projectId: ctx.projectId ?? null,
          originTag: "local-bb",
          summary,
          payload: {
            title,
            message,
            files: stagedFiles,
            ...(target ? { target } : {}),
            ...(threadId ? { threadId } : {}),
          },
        });
        const output = {
          ok: true,
          cursor: event?.cursor ?? 0,
          type: "custom.notify",
          title,
          target,
          files: stagedFiles,
        };
        return {
          exitCode: 0,
          stdout: asJson
            ? `${JSON.stringify(output)}\n`
            : `Sent custom.notify (cursor ${output.cursor}): ${title}${fileNote}\n`,
        };
      }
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
          "Usage: bb remote-bridge <token|notify> [options]\n",
      };
    },
  });
}
