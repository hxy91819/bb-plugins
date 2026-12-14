import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TokenStore } from "../auth.js";
import {
  errorResponse,
  isProjectAllowed,
  jsonResponse,
  parseJsonBody,
  projectForbiddenResponse,
} from "../http-utils.js";

const execFileAsync = promisify(execFile);

export interface DispatchConfig {
  command: string;
  configPath: string;
  dispatchOnly: boolean;
}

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
  onThreadOriginTag?: (threadId: string, originTag: string) => void;
  onThreadOwned?: (threadId: string, tokenId: string, originTag?: string) => void;
  getDispatchConfig?: () => Promise<DispatchConfig>;
}

const dispatchSchema = z
  .object({
    projectId: z.string().trim().min(1),
    task: z.string().min(1),
    difficulty: z.enum(["simple", "medium", "complex"]).optional(),
    purpose: z.enum(["work", "review", "advise"]).default("work"),
    advisor: z.string().trim().min(1).max(80).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    environmentId: z.string().trim().min(1).optional(),
    permissionMode: z.enum(["accept-edits", "auto", "full"]).optional(),
    reasoningLevel: z.string().trim().min(1).optional(),
    fileIds: z.array(z.string().trim().min(1)).max(20).optional(),
    originTag: z.string().trim().min(1).max(120).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.purpose === "advise") {
      if (val.difficulty) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Do not specify 'difficulty' when purpose is 'advise'",
          path: ["difficulty"],
        });
      }
    } else if (!val.difficulty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "'difficulty' (simple|medium|complex) is required unless purpose is 'advise'",
        path: ["difficulty"],
      });
    }
  });

const spawnSchema = z.object({
  projectId: z.string().trim().min(1),
  prompt: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  environmentId: z.string().trim().min(1).optional(),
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
  fileIds: z.array(z.string().trim().min(1)).max(20).optional(),
  originTag: z.string().trim().min(1).max(120).optional(),
  watch: z.boolean().optional(),
});

const stopSchema = z.object({
  threadId: z.string().trim().min(1),
});

const respondInteractionSchema = z.object({
  threadId: z.string().trim().min(1),
  interactionId: z.string().trim().min(1),
  value: z.unknown(),
});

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
): Promise<
  { ok: true; blocks: PromptInputBlock[] } | { ok: false; response: Response }
> {
  const blocks: PromptInputBlock[] = [{ type: "text", text, mentions: [] }];
  if (!fileIds || fileIds.length === 0) {
    return { ok: true, blocks };
  }
  if (!readStagedFile) {
    return {
      ok: false,
      response: errorResponse(
        500,
        "files_unavailable",
        "File staging is not initialized",
      ),
    };
  }
  for (const fileId of fileIds) {
    const staged = await readStagedFile(fileId);
    if (!staged) {
      return {
        ok: false,
        response: errorResponse(
          404,
          "file_not_found",
          `Staged file not found or expired: ${fileId}`,
        ),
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
  const {
    bb,
    tokens,
    getAllowedProjectIds,
    readStagedFile,
    onThreadOriginTag,
    onThreadOwned,
    getDispatchConfig,
  } = deps;

  async function requireAllowedThread(threadId: string) {
    const allowed = await getAllowedProjectIds();
    const thread = await bb.sdk.threads.get({ threadId });
    if (!isProjectAllowed(allowed, thread.projectId)) {
      return {
        ok: false as const,
        response: projectForbiddenResponse(thread.projectId),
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
      const allowed = await getAllowedProjectIds();
      const allProjects = await bb.sdk.projects.list();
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
        return projectForbiddenResponse(projectId);
      }
      const limit = parseOptionalInt(context.req.query("limit"), 1, 200);
      const offset = parseOptionalInt(context.req.query("offset"), 0, 100_000);
      const includeArchivedRaw =
        context.req.query("includeArchived") ?? context.req.query("archived");
      const archived =
        includeArchivedRaw !== undefined
          ? parseBoolParam(includeArchivedRaw)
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
      const dispatchCfg = getDispatchConfig
        ? await getDispatchConfig()
        : { command: "", configPath: "", dispatchOnly: false };
      if (dispatchCfg.dispatchOnly) {
        return errorResponse(
          403,
          "dispatch_only",
          "Direct thread spawn with arbitrary provider/model is disabled; use POST /v1/threads/dispatch instead",
        );
      }
      const parsed = await parseJsonBody(context, (raw) => spawnSchema.parse(raw));
      if (!parsed.ok) return parsed.response;
      const data = parsed.data;
      const allowed = await getAllowedProjectIds();
      if (!isProjectAllowed(allowed, data.projectId)) {
        return projectForbiddenResponse(data.projectId);
      }

      const environment = data.environmentId
        ? { type: "reuse" as const, environmentId: data.environmentId }
        : { type: "project-default" as const };
      const sharedOptions = {
        projectId: data.projectId,
        environment,
        ...(data.title ? { title: data.title } : {}),
        ...(data.providerId ? { providerId: data.providerId } : {}),
        ...(data.model ? { model: data.model } : {}),
        ...(data.reasoningLevel ? { reasoningLevel: data.reasoningLevel } : {}),
        ...(data.permissionMode ? { permissionMode: data.permissionMode } : {}),
        ...(data.originTag
          ? { pluginMetadata: { originTag: data.originTag } }
          : {}),
      };

      let thread;
      if (data.fileIds && data.fileIds.length > 0) {
        const built = await buildInputWithAttachments(
          bb,
          data.projectId,
          data.prompt,
          data.fileIds,
          readStagedFile,
        );
        if (!built.ok) return built.response;
        thread = await bb.sdk.threads.spawn({
          ...sharedOptions,
          input: built.blocks,
        });
      } else {
        thread = await bb.sdk.threads.spawn({
          ...sharedOptions,
          prompt: data.prompt,
        });
      }

      onThreadOwned?.(thread.id, auth.principal.tokenId, data.originTag);
      if (data.originTag) {
        onThreadOriginTag?.(thread.id, data.originTag);
      }
      return jsonResponse({ ok: true, thread }, 201);
    },
    { auth: "none" },
  );

  bb.http.route(
    "POST",
    "/v1/threads/dispatch",
    async (context) => {
      const auth = await tokens.requireAuth(context, "threads:write");
      if (!auth.ok) return auth.response;
      const dispatchCfg = getDispatchConfig
        ? await getDispatchConfig()
        : { command: "", configPath: "", dispatchOnly: false };
      if (!dispatchCfg.command) {
        return errorResponse(
          400,
          "dispatch_not_configured",
          "Configure 'dispatchCommand' in remote-bridge plugin settings to enable /v1/threads/dispatch",
        );
      }
      const parsed = await parseJsonBody(context, (raw) =>
        dispatchSchema.parse(raw),
      );
      if (!parsed.ok) return parsed.response;
      const data = parsed.data;
      const allowed = await getAllowedProjectIds();
      if (!isProjectAllowed(allowed, data.projectId)) {
        return projectForbiddenResponse(data.projectId);
      }

      let resolvedEnvironment = data.environmentId;
      if (!resolvedEnvironment) {
        try {
          const envs = await bb.sdk.environments.list({
            projectId: data.projectId,
          });
          const preferred =
            envs.find(
              (env) =>
                env.lifecycle?.phase === "active" &&
                env.status === "ready" &&
                !env.isWorktree,
            ) ??
            envs.find((env) => env.lifecycle?.phase === "active") ??
            envs[0];
          if (preferred?.id) {
            resolvedEnvironment = preferred.id;
          }
        } catch {
          // Fall back to project default source path
        }
        if (!resolvedEnvironment) {
          try {
            const project = await bb.sdk.projects.get({
              projectId: data.projectId,
            });
            const defaultSource =
              project.sources.find((s) => s.isDefault) ?? project.sources[0];
            if (defaultSource?.path) {
              resolvedEnvironment = defaultSource.path;
            }
          } catch {
            // Let dispatchCommand report if environment is still missing
          }
        }
      }

      const useDryRun = Boolean(
        data.dryRun || (data.fileIds && data.fileIds.length > 0),
      );
      const args: string[] = [
        "--project",
        data.projectId,
        "--purpose",
        data.purpose,
        "--task",
        data.task,
        "--no-report-protocol",
      ];
      if (data.difficulty) {
        args.push("--difficulty", data.difficulty);
      }
      if (data.advisor) {
        args.push("--advisor", data.advisor);
      }
      if (data.title) {
        args.push("--title", data.title);
      }
      if (resolvedEnvironment) {
        args.push("--environment", resolvedEnvironment);
      }
      if (data.permissionMode) {
        args.push("--permission-mode", data.permissionMode);
      }
      if (data.reasoningLevel) {
        args.push("--reasoning", data.reasoningLevel);
      }
      if (dispatchCfg.configPath) {
        args.push("--config", dispatchCfg.configPath);
      }
      if (useDryRun) {
        args.push("--dry-run");
      }

      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      delete childEnv.BB_THREAD_ID;
      delete childEnv.BB_PROJECT_ID;
      delete childEnv.BB_ENVIRONMENT_ID;

      let stdout: string;
      try {
        const res = await execFileAsync(dispatchCfg.command, args, {
          env: childEnv,
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
        });
        stdout = res.stdout;
      } catch (error) {
        const err = error as { stderr?: string; stdout?: string; message?: string };
        const detail = (err.stderr || err.stdout || err.message || "dispatch failed").trim();
        return errorResponse(502, "dispatch_failed", detail.slice(0, 1200));
      }

      let dispatchResult: {
        dry_run?: boolean;
        thread_id?: string;
        selection?: {
          provider?: string;
          model?: string;
          reasoning?: string | null;
          permission_mode?: "accept-edits" | "auto" | "full" | null;
          title?: string | null;
          environment?: string | null;
          [key: string]: unknown;
        };
      };
      try {
        dispatchResult = JSON.parse(stdout) as typeof dispatchResult;
      } catch {
        return errorResponse(
          502,
          "dispatch_invalid_output",
          `dispatchCommand returned non-JSON output: ${stdout.slice(0, 400)}`,
        );
      }

      if (data.dryRun) {
        return jsonResponse({
          ok: true,
          dryRun: true,
          selection: dispatchResult.selection ?? null,
        });
      }

      if (data.fileIds && data.fileIds.length > 0) {
        const sel = dispatchResult.selection;
        if (!sel?.provider || !sel?.model) {
          return errorResponse(
            502,
            "dispatch_missing_selection",
            "dispatchCommand dry-run did not return provider/model selection",
          );
        }
        const built = await buildInputWithAttachments(
          bb,
          data.projectId,
          data.task,
          data.fileIds,
          readStagedFile,
        );
        if (!built.ok) return built.response;
        const envId = data.environmentId ?? sel.environment ?? undefined;
        const thread = await bb.sdk.threads.spawn({
          projectId: data.projectId,
          environment: envId
            ? { type: "reuse", environmentId: envId }
            : { type: "project-default" },
          input: built.blocks,
          providerId: sel.provider,
          model: sel.model,
          ...(sel.title ? { title: sel.title } : {}),
          ...(sel.reasoning ? { reasoningLevel: sel.reasoning } : {}),
          ...(sel.permission_mode
            ? { permissionMode: sel.permission_mode }
            : {}),
          ...(data.originTag
            ? { pluginMetadata: { originTag: data.originTag } }
            : {}),
        });
        onThreadOwned?.(thread.id, auth.principal.tokenId, data.originTag);
        return jsonResponse(
          {
            ok: true,
            dryRun: false,
            threadId: thread.id,
            thread,
            selection: sel,
          },
          201,
        );
      }

      const threadId = dispatchResult.thread_id;
      if (!threadId) {
        return errorResponse(
          502,
          "dispatch_missing_thread_id",
          "dispatchCommand did not return thread_id",
        );
      }
      onThreadOwned?.(threadId, auth.principal.tokenId, data.originTag);
      let thread: unknown = null;
      try {
        thread = await bb.sdk.threads.get({ threadId });
      } catch {
        // Optional enrichment
      }
      return jsonResponse(
        {
          ok: true,
          dryRun: false,
          threadId,
          ...(thread ? { thread } : {}),
          selection: dispatchResult.selection ?? null,
        },
        201,
      );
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
      if (data.watch) {
        onThreadOwned?.(data.threadId, auth.principal.tokenId, data.originTag);
      }
      if (data.originTag) {
        onThreadOriginTag?.(data.threadId, data.originTag);
      }
      const result = await bb.sdk.threads.send({
        threadId: data.threadId,
        mode: "auto",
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
