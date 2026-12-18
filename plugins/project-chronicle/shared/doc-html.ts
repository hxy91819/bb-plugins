export interface ExtractedBacklink {
  projectId: string;
  headingTitle: string;
  sessionId: string;
  sentence: string;
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function unescapeHtml(raw: string): string {
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function stripTags(html: string): string {
  return unescapeHtml(html.replace(/<[^>]+>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeHeadingKey(title: string): string {
  return title.replace(/\s+/gu, " ").trim().toLowerCase();
}

const HANDOFF_THREAD_PATTERN = /^\s*Continue from @thread:([A-Za-z0-9_-]+)/iu;

export function extractHandoffSourceThreadId(thread: {
  title?: string | null;
  titleFallback?: string | null;
  sourceThreadId?: string | null;
}): string | null {
  const explicitSource = thread.sourceThreadId?.trim();
  if (explicitSource) return explicitSource;
  const fallbackMatch = thread.titleFallback?.match(HANDOFF_THREAD_PATTERN);
  if (fallbackMatch?.[1]) return fallbackMatch[1];
  const titleMatch = thread.title?.match(HANDOFF_THREAD_PATTERN);
  if (titleMatch?.[1]) return titleMatch[1];
  return null;
}

export function replaceSessionIdInHtml(
  html: string,
  oldSessionId: string,
  newSessionId: string,
): { html: string; replaced: boolean } {
  const oldAttr = `data-session-id="${escapeHtml(oldSessionId)}"`;
  if (!html.includes(oldAttr)) {
    return { html, replaced: false };
  }
  const newAttr = `data-session-id="${escapeHtml(newSessionId)}"`;
  return {
    html: html.replaceAll(oldAttr, newAttr),
    replaced: true,
  };
}

export function buildSessionLinkSpan(args: {
  sessionId: string;
  sentence: string;
  createdAt: number;
}): string {
  return `<span data-session-link="true" data-session-id="${escapeHtml(args.sessionId)}" data-session-created-at="${String(Math.floor(args.createdAt))}">${escapeHtml(args.sentence)}</span>`;
}

export function extractLinkedSessionIds(html: string): Set<string> {
  const ids = new Set<string>();
  const pattern = /data-session-id="([^"]+)"/gu;
  for (const match of html.matchAll(pattern)) {
    const id = match[1];
    if (id) ids.add(unescapeHtml(id));
  }
  return ids;
}

export function extractBacklinksFromHtml(
  projectId: string,
  html: string,
): ExtractedBacklink[] {
  const results: ExtractedBacklink[] = [];
  const bySession = new Map<string, ExtractedBacklink>();
  const h2Matches = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/giu)].map(
    (match) => ({
      index: match.index ?? 0,
      title: stripTags(match[1] ?? ""),
    }),
  );

  const spanPattern =
    /<span\b[^>]*data-session-id="([^"]+)"[^>]*>([\s\S]*?)<\/span>/giu;
  for (const match of html.matchAll(spanPattern)) {
    const sessionId = unescapeHtml(match[1] ?? "").trim();
    const fragment = stripTags(match[2] ?? "");
    if (!sessionId || !fragment) continue;

    const existing = bySession.get(sessionId);
    if (existing) {
      if (existing.sentence.length < 160) {
        existing.sentence = `${existing.sentence} ${fragment}`.slice(0, 160);
      }
      continue;
    }

    const pos = match.index ?? 0;
    let headingTitle = "项目文档";
    for (const h2 of h2Matches) {
      if (h2.index <= pos) headingTitle = h2.title || "项目文档";
      else break;
    }

    const entry: ExtractedBacklink = {
      projectId,
      headingTitle,
      sessionId,
      sentence: fragment.slice(0, 160),
    };
    bySession.set(sessionId, entry);
    results.push(entry);
  }

  return results;
}

export function extractH2TitlesFromHtml(html: string): string[] {
  const titles: string[] = [];
  const pattern = /<h2\b[^>]*>([\s\S]*?)<\/h2>/giu;
  for (const match of html.matchAll(pattern)) {
    const title = stripTags(match[1] ?? "");
    if (title) titles.push(title);
  }
  return titles;
}

export function buildEmptyProjectHtml(projectName?: string): string {
  const safeTitle = escapeHtml(projectName?.trim() || "项目开发活文档");
  return `<h1>${safeTitle}</h1><h2>核心功能</h2><p></p>`;
}

export function insertSessionSentenceIntoHtml(
  html: string,
  args: {
    headingTitle: string;
    headingSummary?: string;
    sessionId: string;
    sentence: string;
    createdAt: number;
  },
): string {
  const span = buildSessionLinkSpan({
    sessionId: args.sessionId,
    sentence: args.sentence,
    createdAt: args.createdAt,
  });

  const baseHtml = html.trim() ? html : buildEmptyProjectHtml();
  const targetNorm = normalizeHeadingKey(args.headingTitle);
  const h2Matches = [...baseHtml.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/giu)];

  for (let i = 0; i < h2Matches.length; i += 1) {
    const current = h2Matches[i];
    if (!current || current.index === undefined) continue;
    const title = stripTags(current[1] ?? "");
    if (normalizeHeadingKey(title) !== targetNorm) continue;

    const sectionStart = current.index + current[0].length;
    const nextHeading = h2Matches[i + 1];
    const sectionEnd =
      nextHeading?.index !== undefined ? nextHeading.index : baseHtml.length;
    const sectionBody = baseHtml.slice(sectionStart, sectionEnd);
    const lastCloseP = sectionBody.lastIndexOf("</p>");

    if (lastCloseP !== -1) {
      const insertAt = sectionStart + lastCloseP;
      return `${baseHtml.slice(0, insertAt)} ${span}${baseHtml.slice(insertAt)}`;
    }
    return `${baseHtml.slice(0, sectionEnd)}<p>${span}</p>${baseHtml.slice(sectionEnd)}`;
  }

  return `${baseHtml}<h2>${escapeHtml(args.headingTitle.trim())}</h2><p>${span}</p>`;
}
