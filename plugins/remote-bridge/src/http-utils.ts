import type { Context } from "hono";

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
): Response {
  return jsonResponse({ ok: false, error: { code, message } }, status);
}

export async function parseJsonBody<T>(
  context: Context,
  parse: (value: unknown) => T,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await context.req.json();
  } catch {
    return {
      ok: false,
      response: errorResponse(400, "invalid_json", "Request body must be valid JSON"),
    };
  }
  try {
    return { ok: true, data: parse(raw) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request payload";
    return {
      ok: false,
      response: errorResponse(400, "invalid_input", message),
    };
  }
}

export function parseCsvList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function isProjectAllowed(allowed: string[], projectId: string): boolean {
  if (allowed.length === 0) return true;
  return allowed.includes(projectId);
}

export function projectForbiddenResponse(projectId: string): Response {
  return errorResponse(
    403,
    "project_forbidden",
    `Project ${projectId} is not in allowedProjectIds`,
  );
}
