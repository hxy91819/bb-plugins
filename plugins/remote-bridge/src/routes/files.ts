import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { TokenStore } from "../auth.js";
import type { BridgeDatabase } from "../db.js";
import {
  errorResponse,
  isProjectAllowed,
  jsonResponse,
  projectForbiddenResponse,
} from "../http-utils.js";
import type { StagedFileAttachment } from "./threads.js";

export interface FileRoutesDeps {
  bb: BbPluginApi;
  db: BridgeDatabase;
  tokens: TokenStore;
  getAllowedProjectIds: () => Promise<string[]>;
  getMaxUploadBytes: () => Promise<number>;
  getFileTtlSeconds: () => Promise<number>;
}

interface FileDbRow {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  storage_path: string;
  created_at: number;
  expires_at: number;
}

function sanitizeFilename(raw: string | undefined): string {
  const base = basename((raw ?? "upload.bin").replaceAll("\\", "/")).trim();
  const cleaned = base.replace(/[\r\n\0"<>|:*?]/g, "_");
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "upload.bin";
}

function contentDispositionAttachment(filename: string): string {
  const safeAscii = sanitizeFilename(filename).replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(sanitizeFilename(filename));
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

function buildAttachmentResponse(
  bytes: Uint8Array,
  filename: string,
  mimeType: string | undefined,
): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "content-type": mimeType || "application/octet-stream",
      "content-length": String(bytes.byteLength),
      "content-disposition": contentDispositionAttachment(filename),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

export function validateRelativeArtifactPath(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/")
  ) {
    return null;
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return null;
  }
  const normalized = posix.normalize(trimmed);
  if (
    normalized.startsWith("/") ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return null;
  }
  return normalized;
}

export function createFileStaging(deps: FileRoutesDeps) {
  const {
    bb,
    db,
    tokens,
    getAllowedProjectIds,
    getMaxUploadBytes,
    getFileTtlSeconds,
  } = deps;

  const insertFileStmt = db.prepare(
    `INSERT INTO files (id, filename, mime_type, size_bytes, sha256, storage_path, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const findFileStmt = db.prepare(
    `SELECT id, filename, mime_type, size_bytes, sha256, storage_path, created_at, expires_at
     FROM files WHERE id = ?`,
  );
  const listExpiredStmt = db.prepare(
    `SELECT id, storage_path FROM files WHERE expires_at <= ?`,
  );
  const deleteFileStmt = db.prepare(`DELETE FROM files WHERE id = ?`);

  function getStagingDir(): string {
    return join(
      bb.server.experimental_dataDir,
      "plugins",
      bb.pluginId,
      "staged-files",
    );
  }

  async function pruneExpiredFiles(): Promise<void> {
    if (!db.open) return;
    let expired: Array<{ id: string; storage_path: string }>;
    try {
      expired = listExpiredStmt.all(Date.now()) as Array<{
        id: string;
        storage_path: string;
      }>;
    } catch {
      return;
    }
    for (const row of expired) {
      if (!db.open) return;
      deleteFileStmt.run(row.id);
      await rm(row.storage_path, { force: true }).catch(() => undefined);
    }
  }

  async function readStagedFile(
    fileId: string,
  ): Promise<StagedFileAttachment | null> {
    const row = findFileStmt.get(fileId) as FileDbRow | undefined;
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      deleteFileStmt.run(row.id);
      await rm(row.storage_path, { force: true }).catch(() => undefined);
      return null;
    }
    try {
      const bytes = await readFile(row.storage_path);
      return {
        id: row.id,
        filename: row.filename,
        mimeType: row.mime_type,
        bytes: new Uint8Array(bytes),
      };
    } catch {
      deleteFileStmt.run(row.id);
      return null;
    }
  }

  async function stageBytes(input: {
    bytes: Uint8Array;
    filename: string;
    mimeType: string;
    ttlSeconds?: number;
  }): Promise<
    | {
        ok: true;
        fileId: string;
        filename: string;
        mimeType: string;
        size: number;
        sha256: string;
        expiresAt: number;
      }
    | { ok: false; code: "file_too_large"; message: string }
  > {
    const maxBytes = Math.max(1024, await getMaxUploadBytes());
    const defaultTtlSeconds = Math.max(1, await getFileTtlSeconds());
    if (input.bytes.byteLength > maxBytes) {
      return {
        ok: false,
        code: "file_too_large",
        message: `File size ${input.bytes.byteLength} exceeds maxUploadBytes (${maxBytes})`,
      };
    }
    const ttlSeconds =
      input.ttlSeconds && Number.isFinite(input.ttlSeconds) && input.ttlSeconds > 0
        ? Math.min(input.ttlSeconds, defaultTtlSeconds)
        : defaultTtlSeconds;

    await pruneExpiredFiles();
    const stagingDir = getStagingDir();
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });

    const filename = sanitizeFilename(input.filename);
    const mimeType = input.mimeType || "application/octet-stream";
    const fileId = `fil_${randomUUID().replaceAll("-", "")}`;
    const storagePath = join(stagingDir, fileId);
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const now = Date.now();
    const expiresAt = now + Math.round(ttlSeconds * 1000);

    await writeFile(storagePath, input.bytes, { mode: 0o600 });
    insertFileStmt.run(
      fileId,
      filename,
      mimeType,
      input.bytes.byteLength,
      sha256,
      storagePath,
      now,
      expiresAt,
    );
    return {
      ok: true,
      fileId,
      filename,
      mimeType,
      size: input.bytes.byteLength,
      sha256,
      expiresAt,
    };
  }

  async function stageLocalFile(localPath: string) {
    const bytes = new Uint8Array(await readFile(localPath));
    const filename = sanitizeFilename(basename(localPath));
    return stageBytes({
      bytes,
      filename,
      mimeType: "application/octet-stream",
    });
  }

  bb.http.route(
    "POST",
    "/v1/files/upload",
    async (context) => {
      const auth = await tokens.requireAuth(context, "files:write");
      if (!auth.ok) return auth.response;

      const maxBytes = Math.max(1024, await getMaxUploadBytes());
      const defaultTtlSeconds = Math.max(1, await getFileTtlSeconds());
      const contentType = context.req.header("content-type") ?? "";
      const contentLengthHeader = context.req.header("content-length");
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > maxBytes + 65_536) {
          return errorResponse(
            413,
            "file_too_large",
            `File exceeds maxUploadBytes (${maxBytes})`,
          );
        }
      }

      let bytes: Uint8Array;
      let filename = sanitizeFilename(context.req.header("x-filename"));
      let mimeType = "application/octet-stream";
      let ttlSeconds = defaultTtlSeconds;

      if (contentType.toLowerCase().includes("multipart/form-data")) {
        let formData: FormData;
        try {
          formData = await context.req.raw.formData();
        } catch {
          return errorResponse(
            400,
            "invalid_multipart",
            "Malformed multipart/form-data payload",
          );
        }
        const entry = formData.get("file");
        if (!entry || typeof entry === "string") {
          return errorResponse(
            400,
            "missing_file",
            "Multipart form must contain a binary 'file' field",
          );
        }
        const overrideName = formData.get("filename");
        const ttlField = formData.get("ttlSeconds");
        if (typeof ttlField === "string") {
          const parsedTtl = Number.parseFloat(ttlField);
          if (Number.isFinite(parsedTtl) && parsedTtl > 0) {
            ttlSeconds = Math.min(parsedTtl, defaultTtlSeconds);
          }
        }
        filename = sanitizeFilename(
          typeof overrideName === "string" && overrideName.trim().length > 0
            ? overrideName
            : entry.name || filename,
        );
        mimeType = entry.type || "application/octet-stream";
        bytes = new Uint8Array(await entry.arrayBuffer());
      } else {
        mimeType =
          contentType.split(";")[0]?.trim() || "application/octet-stream";
        const ttlHeader = context.req.header("x-file-ttl-seconds");
        if (ttlHeader) {
          const parsedTtl = Number.parseFloat(ttlHeader);
          if (Number.isFinite(parsedTtl) && parsedTtl > 0) {
            ttlSeconds = Math.min(parsedTtl, defaultTtlSeconds);
          }
        }
        bytes = new Uint8Array(await context.req.raw.arrayBuffer());
      }

      const stagedResult = await stageBytes({
        bytes,
        filename,
        mimeType,
        ttlSeconds,
      });
      if (!stagedResult.ok) {
        return errorResponse(413, stagedResult.code, stagedResult.message);
      }

      return jsonResponse(stagedResult, 201);
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/files/download",
    async (context) => {
      const auth = await tokens.requireAuth(context, "files:read");
      if (!auth.ok) return auth.response;
      const fileId = context.req.query("id")?.trim();
      if (!fileId) {
        return errorResponse(400, "missing_id", "Query parameter 'id' is required");
      }
      const staged = await readStagedFile(fileId);
      if (!staged) {
        return errorResponse(404, "not_found", "File not found or expired");
      }
      return buildAttachmentResponse(
        staged.bytes,
        staged.filename,
        staged.mimeType,
      );
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/files/thread-list",
    async (context) => {
      const auth = await tokens.requireAuth(context, "files:read");
      if (!auth.ok) return auth.response;
      const threadId = context.req.query("threadId")?.trim();
      if (!threadId) {
        return errorResponse(
          400,
          "missing_thread_id",
          "Query parameter 'threadId' is required",
        );
      }
      const thread = await bb.sdk.threads.get({ threadId });
      const allowed = await getAllowedProjectIds();
      if (!isProjectAllowed(allowed, thread.projectId)) {
        return projectForbiddenResponse(thread.projectId);
      }
      const listing = await bb.sdk.threads.storageFiles({ threadId });
      return jsonResponse({ ok: true, threadId, ...listing });
    },
    { auth: "none" },
  );

  bb.http.route(
    "GET",
    "/v1/files/thread-download",
    async (context) => {
      const auth = await tokens.requireAuth(context, "files:read");
      if (!auth.ok) return auth.response;
      const threadId = context.req.query("threadId")?.trim();
      const rawPath = context.req.query("path");
      if (!threadId) {
        return errorResponse(
          400,
          "missing_thread_id",
          "Query parameter 'threadId' is required",
        );
      }
      const safeRelPath = validateRelativeArtifactPath(rawPath);
      if (!safeRelPath) {
        return errorResponse(
          400,
          "invalid_path",
          "Artifact path must be a safe relative path without traversal segments",
        );
      }
      const thread = await bb.sdk.threads.get({ threadId });
      const allowed = await getAllowedProjectIds();
      if (!isProjectAllowed(allowed, thread.projectId)) {
        return projectForbiddenResponse(thread.projectId);
      }
      const location = await bb.sdk.threads.storageLocation({ threadId });
      const absolutePath = posix.join(location.storageRootPath, safeRelPath);
      const readResult = await bb.sdk.files.read({
        hostId: location.hostId,
        rootPath: location.storageRootPath,
        path: absolutePath,
      });
      const bytes =
        readResult.contentEncoding === "base64"
          ? Buffer.from(readResult.content, "base64")
          : Buffer.from(readResult.content, "utf8");
      const filename = sanitizeFilename(posix.basename(safeRelPath));
      return buildAttachmentResponse(bytes, filename, readResult.mimeType);
    },
    { auth: "none" },
  );

  return {
    readStagedFile,
    stageLocalFile,
    pruneExpiredFiles,
  };
}
