import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { z } from "zod";
import type { BridgeDatabase } from "./db.js";
import { errorResponse } from "./http-utils.js";

export const ALL_SCOPES = [
  "threads:read",
  "threads:write",
  "files:read",
  "files:write",
  "events:read",
  "admin",
] as const;

export type BridgeScope = (typeof ALL_SCOPES)[number];

export const scopeSchema = z.enum(ALL_SCOPES);

export interface AuthPrincipal {
  tokenId: string;
  name: string;
  scopes: BridgeScope[];
}

export interface TokenRecord {
  id: string;
  name: string;
  scopes: BridgeScope[];
  createdAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

interface TokenDbRow {
  id: string;
  name: string;
  token_hash: string;
  scopes_json: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeStringEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

export function createTokenStore(
  db: BridgeDatabase,
  getBootstrapAdminToken: () => Promise<string>,
) {
  const insertStmt = db.prepare(
    `INSERT INTO tokens (id, name, token_hash, scopes_json, created_at, revoked_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
  );
  const findByIdStmt = db.prepare(
    `SELECT id, name, token_hash, scopes_json, created_at, revoked_at, last_used_at
     FROM tokens WHERE id = ?`,
  );
  const listStmt = db.prepare(
    `SELECT id, name, token_hash, scopes_json, created_at, revoked_at, last_used_at
     FROM tokens ORDER BY created_at DESC`,
  );
  const revokeStmt = db.prepare(
    `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
  );
  const touchStmt = db.prepare(
    `UPDATE tokens SET last_used_at = ? WHERE id = ?`,
  );

  function createToken(input: {
    name: string;
    scopes: BridgeScope[];
  }): TokenRecord & { token: string } {
    const uniqueScopes = [...new Set(input.scopes)];
    const id = `tok_${randomBytes(6).toString("hex")}`;
    const secret = randomBytes(24).toString("base64url");
    const rawToken = `bbrb_${id}.${secret}`;
    const hash = sha256Hex(rawToken);
    const now = Date.now();
    insertStmt.run(id, input.name, hash, JSON.stringify(uniqueScopes), now);
    return {
      id,
      name: input.name,
      scopes: uniqueScopes,
      createdAt: now,
      revokedAt: null,
      lastUsedAt: null,
      token: rawToken,
    };
  }

  function listTokens(): TokenRecord[] {
    const rows = listStmt.all() as TokenDbRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      scopes: z.array(scopeSchema).parse(JSON.parse(row.scopes_json)),
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      lastUsedAt: row.last_used_at,
    }));
  }

  function revokeToken(id: string): boolean {
    const result = revokeStmt.run(Date.now(), id);
    return result.changes > 0;
  }

  function rotateToken(id: string): (TokenRecord & { token: string }) | null {
    const existing = findByIdStmt.get(id) as TokenDbRow | undefined;
    if (!existing || existing.revoked_at !== null) {
      return null;
    }
    const scopes = z.array(scopeSchema).parse(JSON.parse(existing.scopes_json));
    const rotateTx = db.transaction(() => {
      revokeStmt.run(Date.now(), id);
      return createToken({ name: existing.name, scopes });
    });
    return rotateTx();
  }

  async function authenticateRequest(
    request: Request,
  ): Promise<{ ok: true; principal: AuthPrincipal } | { ok: false; response: Response }> {
    const url = new URL(request.url);
    if (url.searchParams.has("token")) {
      return {
        ok: false,
        response: errorResponse(
          401,
          "query_token_forbidden",
          "Pass credentials via Authorization: Bearer header, not query parameters",
        ),
      };
    }

    const authHeader = request.headers.get("authorization") ?? "";
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      return {
        ok: false,
        response: errorResponse(
          401,
          "unauthorized",
          "Missing or malformed Authorization: Bearer token",
        ),
      };
    }
    const supplied = match[1];

    const bootstrapToken = (await getBootstrapAdminToken()).trim();
    if (bootstrapToken.length > 0 && safeStringEqual(supplied, bootstrapToken)) {
      return {
        ok: true,
        principal: {
          tokenId: "bootstrap-admin",
          name: "Bootstrap Admin",
          scopes: [...ALL_SCOPES],
        },
      };
    }

    const parsed = supplied.match(/^bbrb_(tok_[a-f0-9]+)\.([A-Za-z0-9_-]+)$/);
    if (!parsed) {
      return {
        ok: false,
        response: errorResponse(401, "unauthorized", "Invalid bearer token"),
      };
    }
    const tokenId = parsed[1];
    const row = findByIdStmt.get(tokenId) as TokenDbRow | undefined;
    if (!row || row.revoked_at !== null) {
      return {
        ok: false,
        response: errorResponse(401, "unauthorized", "Invalid or revoked bearer token"),
      };
    }
    const expectedHash = row.token_hash;
    const suppliedHash = sha256Hex(supplied);
    if (!safeStringEqual(suppliedHash, expectedHash)) {
      return {
        ok: false,
        response: errorResponse(401, "unauthorized", "Invalid bearer token"),
      };
    }
    const scopes = z.array(scopeSchema).parse(JSON.parse(row.scopes_json));
    touchStmt.run(Date.now(), row.id);
    return {
      ok: true,
      principal: {
        tokenId: row.id,
        name: row.name,
        scopes,
      },
    };
  }

  function hasScope(principal: AuthPrincipal, required?: BridgeScope): boolean {
    if (!required) return true;
    return principal.scopes.includes("admin") || principal.scopes.includes(required);
  }

  async function requireAuth(
    context: Context,
    requiredScope?: BridgeScope,
  ): Promise<{ ok: true; principal: AuthPrincipal } | { ok: false; response: Response }> {
    const auth = await authenticateRequest(context.req.raw);
    if (!auth.ok) return auth;
    if (!hasScope(auth.principal, requiredScope)) {
      return {
        ok: false,
        response: errorResponse(
          403,
          "forbidden_scope",
          `Token is missing required scope: ${requiredScope}`,
        ),
      };
    }
    return auth;
  }

  return {
    createToken,
    listTokens,
    revokeToken,
    rotateToken,
    authenticateRequest,
    hasScope,
    requireAuth,
  };
}

export type TokenStore = ReturnType<typeof createTokenStore>;
