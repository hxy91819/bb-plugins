import { Extension, Mark, mergeAttributes } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { normalizeHeadingKey } from "../../shared/doc-html.js";

export type SessionLivePhase =
  | "idle"
  | "starting"
  | "streaming"
  | "waiting-input"
  | "error";

export interface SessionRuntimeMeta {
  phase: SessionLivePhase;
  statusLabel: string | null;
  liveSnippet: string | null;
  sessionTitle: string | null;
  createdAt: number | null;
}

export interface HeadingOutlineItem {
  key: string;
  title: string;
  pos: number;
  collapsed: boolean;
  sentenceCount: number;
  activeCount: number;
}

export interface SessionLinkRangeInfo {
  sessionId: string;
  createdAt: number | null;
  from: number;
  to: number;
  sentence: string;
  headingTitle: string;
}

export interface PlainTextRange {
  from: number;
  to: number;
  text: string;
}

export interface PendingPlainTextBundle {
  ranges: PlainTextRange[];
  prompt: string;
  headingTitle: string | null;
  blockCount: number;
}

export interface ChronicleDecorationContext {
  collapsedHeadingKeys: ReadonlySet<string>;
  selectedSessionId: string | null;
  searchQuery: string;
  interactionMode: "edit" | "read";
  runtimeBySessionId: ReadonlyMap<string, SessionRuntimeMeta>;
}

export const chronicleDecorationsPluginKey = new PluginKey(
  "bbChronicleDecorations",
);

export const SessionLink = Mark.create({
  name: "sessionLink",
  inclusive: false,
  excludes: "sessionLink",

  addAttributes() {
    return {
      sessionId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-session-id"),
        renderHTML: (attributes) => {
          if (!attributes.sessionId) return {};
          return {
            "data-session-link": "true",
            "data-session-id": String(attributes.sessionId),
          };
        },
      },
      createdAt: {
        default: null,
        parseHTML: (element) => {
          const raw = element.getAttribute("data-session-created-at");
          if (!raw) return null;
          const parsed = Number(raw);
          return Number.isFinite(parsed) ? parsed : null;
        },
        renderHTML: (attributes) => {
          if (
            attributes.createdAt === null ||
            attributes.createdAt === undefined
          ) {
            return {};
          }
          return {
            "data-session-created-at": String(attributes.createdAt),
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      { tag: "span[data-session-link]" },
      { tag: "span[data-session-id]" },
      { tag: "a[data-session-id]" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(
        {
          "data-session-link": "true",
          class: "bb-doc-session-link",
        },
        HTMLAttributes,
      ),
      0,
    ];
  },
});

function isLivePhase(phase: SessionLivePhase | undefined): boolean {
  return (
    phase === "starting" || phase === "streaming" || phase === "waiting-input"
  );
}

export function collectAllUnlinkedPlainText(
  doc: ProseMirrorNode,
): PendingPlainTextBundle {
  const sessionLinkMarkType = doc.type.schema.marks.sessionLink;
  const ranges: PlainTextRange[] = [];
  const blockTexts: string[] = [];
  let currentHeadingTitle: string | null = null;
  let lastMatchedHeadingTitle: string | null = null;

  const visitTextblock = (
    blockNode: ProseMirrorNode,
    blockContentStart: number,
  ) => {
    if (
      blockNode.type.name === "heading" &&
      (blockNode.attrs.level === 1 || blockNode.attrs.level === 2)
    ) {
      return;
    }
    if (
      sessionLinkMarkType &&
      !blockNode.type.allowsMarkType(sessionLinkMarkType)
    ) {
      return;
    }

    const parts: string[] = [];
    let openStart = -1;
    let openEnd = -1;
    let openText = "";

    const flushSegment = () => {
      if (openStart < 0 || openEnd <= openStart) {
        openStart = -1;
        openEnd = -1;
        openText = "";
        return;
      }
      let trimLead = 0;
      while (
        trimLead < openText.length &&
        /\s/u.test(openText[trimLead] ?? "")
      ) {
        trimLead += 1;
      }
      let trimTrail = openText.length;
      while (
        trimTrail > trimLead &&
        /\s/u.test(openText[trimTrail - 1] ?? "")
      ) {
        trimTrail -= 1;
      }
      if (trimTrail > trimLead) {
        const cleanText = openText.slice(trimLead, trimTrail);
        ranges.push({
          from: openStart + trimLead,
          to: openStart + trimTrail,
          text: cleanText,
        });
        parts.push(cleanText);
      }
      openStart = -1;
      openEnd = -1;
      openText = "";
    };

    let inlineOffset = 0;
    blockNode.forEach((child) => {
      const absFrom = blockContentStart + inlineOffset;
      const absTo = absFrom + child.nodeSize;
      inlineOffset += child.nodeSize;

      if (child.isText) {
        const hasLink = child.marks.some(
          (mark) => mark.type.name === "sessionLink",
        );
        if (hasLink) {
          flushSegment();
          return;
        }
        const chunk = child.text ?? "";
        if (openStart >= 0 && openEnd === absFrom) {
          openEnd = absTo;
          openText += chunk;
        } else {
          flushSegment();
          openStart = absFrom;
          openEnd = absTo;
          openText = chunk;
        }
        return;
      }

      if (child.type.name === "hardBreak") {
        flushSegment();
        if (parts.length > 0 && parts.at(-1) !== "\n") {
          parts.push("\n");
        }
        return;
      }

      flushSegment();
    });
    flushSegment();

    const joined = parts
      .reduce((acc, part) => {
        if (part === "\n") return `${acc}\n`;
        if (!acc || acc.endsWith("\n")) return `${acc}${part}`;
        return `${acc} ${part}`;
      }, "")
      .trim();

    if (joined.length > 0) {
      blockTexts.push(joined);
      lastMatchedHeadingTitle = currentHeadingTitle;
    }
  };

  doc.forEach((topNode, topOffset) => {
    if (topNode.type.name === "heading" && topNode.attrs.level === 2) {
      const title = topNode.textContent.trim();
      if (title) currentHeadingTitle = title;
      return;
    }
    if (topNode.type.name === "heading" && topNode.attrs.level === 1) {
      return;
    }
    if (topNode.isTextblock) {
      visitTextblock(topNode, topOffset + 1);
      return;
    }
    topNode.descendants((node, pos) => {
      if (node.isTextblock) {
        visitTextblock(node, topOffset + 1 + pos + 1);
        return false;
      }
      return true;
    });
  });

  return {
    ranges,
    prompt: blockTexts.join("\n"),
    headingTitle: lastMatchedHeadingTitle,
    blockCount: blockTexts.length,
  };
}

export function collectSessionLinkRanges(
  doc: ProseMirrorNode,
): SessionLinkRangeInfo[] {
  const ranges: SessionLinkRangeInfo[] = [];
  let currentHeadingTitle = "项目文档";

  doc.forEach((topNode, topOffset) => {
    if (
      topNode.type.name === "heading" &&
      (topNode.attrs.level === 1 || topNode.attrs.level === 2)
    ) {
      const text = topNode.textContent.trim();
      if (text) currentHeadingTitle = text;
    }

    let openRange: SessionLinkRangeInfo | null = null;
    const flush = () => {
      if (openRange && openRange.sentence.trim().length > 0) {
        ranges.push(openRange);
      }
      openRange = null;
    };

    topNode.descendants((node, pos) => {
      if (!node.isText) return true;
      const mark = node.marks.find(
        (candidate) => candidate.type.name === "sessionLink",
      );
      const sessionId =
        typeof mark?.attrs.sessionId === "string" ? mark.attrs.sessionId : null;
      const createdAt =
        typeof mark?.attrs.createdAt === "number" ? mark.attrs.createdAt : null;
      const absFrom = topOffset + 1 + pos;
      const absTo = absFrom + node.nodeSize;

      if (!sessionId) {
        flush();
        return false;
      }

      if (
        openRange &&
        openRange.sessionId === sessionId &&
        openRange.to === absFrom
      ) {
        openRange.to = absTo;
        openRange.sentence += node.text ?? "";
      } else {
        flush();
        openRange = {
          sessionId,
          createdAt,
          from: absFrom,
          to: absTo,
          sentence: node.text ?? "",
          headingTitle: currentHeadingTitle,
        };
      }
      return false;
    });
    flush();
  });

  return ranges;
}

export function collectHeadingOutline(
  doc: ProseMirrorNode,
  collapsedHeadingKeys: ReadonlySet<string>,
  runtimeBySessionId: ReadonlyMap<string, SessionRuntimeMeta>,
): HeadingOutlineItem[] {
  interface SectionBucket {
    key: string;
    title: string;
    pos: number;
    endPos: number;
    sessionIds: Set<string>;
  }

  const sections: SectionBucket[] = [];
  doc.forEach((node, offset) => {
    const start = offset;
    const end = offset + node.nodeSize;
    if (node.type.name === "heading" && node.attrs.level === 2) {
      const title = node.textContent.trim() || "未命名模块";
      sections.push({
        key: normalizeHeadingKey(title),
        title,
        pos: start,
        endPos: end,
        sessionIds: new Set(),
      });
      return;
    }
    if (node.type.name === "heading" && node.attrs.level === 1) {
      return;
    }
    const activeSection = sections.at(-1);
    if (!activeSection) return;
    activeSection.endPos = end;
    node.descendants((child) => {
      if (!child.isText) return true;
      for (const mark of child.marks) {
        if (
          mark.type.name === "sessionLink" &&
          typeof mark.attrs.sessionId === "string"
        ) {
          activeSection.sessionIds.add(mark.attrs.sessionId);
        }
      }
      return false;
    });
  });

  return sections.map((section) => {
    let activeCount = 0;
    for (const sessionId of section.sessionIds) {
      if (isLivePhase(runtimeBySessionId.get(sessionId)?.phase)) {
        activeCount += 1;
      }
    }
    return {
      key: section.key,
      title: section.title,
      pos: section.pos,
      collapsed: collapsedHeadingKeys.has(section.key),
      sentenceCount: section.sessionIds.size,
      activeCount,
    };
  });
}

function createPulseDotsElement(): HTMLSpanElement {
  const dots = document.createElement("span");
  dots.className = "inline-flex items-center gap-0.5";
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i += 1) {
    const dot = document.createElement("span");
    dot.className = "bb-chronicle-dot";
    dots.append(dot);
  }
  return dots;
}

function buildDecorations(
  doc: ProseMirrorNode,
  context: ChronicleDecorationContext,
): DecorationSet {
  const decorations: Decoration[] = [];
  const normalizedQuery = context.searchQuery.trim().toLowerCase();

  interface TopBlock {
    node: ProseMirrorNode;
    pos: number;
    end: number;
  }

  const blocks: TopBlock[] = [];
  doc.forEach((node, offset) => {
    blocks.push({ node, pos: offset, end: offset + node.nodeSize });
  });

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (
      !block ||
      block.node.type.name !== "heading" ||
      block.node.attrs.level !== 2
    ) {
      continue;
    }

    const title = block.node.textContent.trim() || "未命名模块";
    const key = normalizeHeadingKey(title);
    const bodyBlocks: TopBlock[] = [];
    for (let j = i + 1; j < blocks.length; j += 1) {
      const candidate = blocks[j];
      if (!candidate) break;
      if (
        candidate.node.type.name === "heading" &&
        (candidate.node.attrs.level === 1 || candidate.node.attrs.level === 2)
      ) {
        break;
      }
      bodyBlocks.push(candidate);
    }

    const sectionSessionIds = new Set<string>();
    let previewText = "";
    let sectionHasSearchMatch =
      normalizedQuery.length > 0 &&
      title.toLowerCase().includes(normalizedQuery);

    for (const body of bodyBlocks) {
      const text = body.node.textContent.trim();
      if (!previewText && text) previewText = text;
      if (
        normalizedQuery.length > 0 &&
        text.toLowerCase().includes(normalizedQuery)
      ) {
        sectionHasSearchMatch = true;
      }
      body.node.descendants((child) => {
        if (!child.isText) return true;
        for (const mark of child.marks) {
          if (
            mark.type.name === "sessionLink" &&
            typeof mark.attrs.sessionId === "string"
          ) {
            sectionSessionIds.add(mark.attrs.sessionId);
          }
        }
        return false;
      });
    }

    let activeCount = 0;
    for (const sessionId of sectionSessionIds) {
      if (isLivePhase(context.runtimeBySessionId.get(sessionId)?.phase)) {
        activeCount += 1;
      }
    }

    const isFolded =
      context.collapsedHeadingKeys.has(key) && !sectionHasSearchMatch;

    if (isFolded) {
      decorations.push(
        Decoration.node(block.pos, block.end, {
          "data-folded": "true",
        }),
      );
    }

    decorations.push(
      Decoration.widget(
        block.pos + 1,
        () => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "bb-doc-fold-btn";
          btn.setAttribute("data-fold-key", key);
          btn.setAttribute("aria-expanded", isFolded ? "false" : "true");
          btn.setAttribute(
            "aria-label",
            isFolded ? `展开模块 ${title}` : `折叠模块 ${title}`,
          );
          btn.textContent = isFolded ? "▸" : "▾";
          return btn;
        },
        { side: -1, ignoreSelection: true, key: `fold-btn:${key}:${isFolded}` },
      ),
    );

    if (sectionSessionIds.size > 0 || activeCount > 0) {
      decorations.push(
        Decoration.widget(
          block.end - 1,
          () => {
            const meta = document.createElement("span");
            meta.className = "bb-doc-heading-meta";
            if (sectionSessionIds.size > 0) {
              const count = document.createElement("span");
              count.textContent = `${sectionSessionIds.size} 条关联会话`;
              meta.append(count);
            }
            if (activeCount > 0) {
              const live = document.createElement("span");
              live.className = "bb-doc-heading-live";
              live.append(createPulseDotsElement());
              const label = document.createElement("span");
              label.textContent = `${activeCount} 进行中`;
              live.append(label);
              meta.append(live);
            }
            return meta;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `fold-meta:${key}:${sectionSessionIds.size}:${activeCount}`,
          },
        ),
      );
    }

    if (isFolded) {
      for (const body of bodyBlocks) {
        decorations.push(
          Decoration.node(body.pos, body.end, {
            class: "bb-doc-folded-node",
          }),
        );
      }
      decorations.push(
        Decoration.widget(
          block.end,
          () => {
            const strip = document.createElement("div");
            strip.className = "bb-doc-folded-preview";
            strip.setAttribute("role", "button");
            strip.setAttribute("tabindex", "0");
            strip.setAttribute("data-fold-key", key);
            const textSpan = document.createElement("span");
            textSpan.className = "bb-doc-folded-preview-text";
            textSpan.textContent = previewText || "已折叠该功能模块内容";
            const cta = document.createElement("span");
            cta.className = "bb-doc-folded-preview-cta";
            cta.textContent = "点击展开";
            strip.append(textSpan, cta);
            return strip;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `fold-preview:${key}:${previewText.slice(0, 24)}`,
          },
        ),
      );
    }
  }

  const sessionRanges = collectSessionLinkRanges(doc);
  const lastIndexBySessionId = new Map<string, number>();
  for (let i = 0; i < sessionRanges.length; i += 1) {
    const range = sessionRanges[i];
    if (range) lastIndexBySessionId.set(range.sessionId, i);
  }

  for (let i = 0; i < sessionRanges.length; i += 1) {
    const range = sessionRanges[i];
    if (!range) continue;
    const runtime = context.runtimeBySessionId.get(range.sessionId);
    const phase = runtime?.phase ?? "idle";
    const live = isLivePhase(phase);
    const selected = context.selectedSessionId === range.sessionId;

    decorations.push(
      Decoration.inline(range.from, range.to, {
        "data-selected": selected ? "true" : "false",
        "data-streaming": live ? "true" : "false",
        "data-phase": phase,
      }),
    );

    if (lastIndexBySessionId.get(range.sessionId) !== i) {
      continue;
    }

    if (live || phase === "error") {
      const label =
        runtime?.statusLabel ??
        (phase === "starting"
          ? "准备环境中"
          : phase === "waiting-input"
            ? "等待确认"
            : phase === "error"
              ? "执行中断"
              : "大模型输出中");
      const snippet = runtime?.liveSnippet ?? null;
      decorations.push(
        Decoration.widget(
          range.to,
          () => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "bb-doc-live-pill";
            btn.setAttribute("data-testid", "chronicle-live-pill");
            btn.setAttribute("data-open-session-id", range.sessionId);
            if (phase === "waiting-input") {
              btn.setAttribute("data-tone", "warning");
            } else if (phase === "error") {
              btn.setAttribute("data-tone", "error");
            }
            if (phase === "streaming" || phase === "starting") {
              btn.append(createPulseDotsElement());
            }
            const span = document.createElement("span");
            span.className = "bb-doc-live-pill-text";
            span.textContent = snippet ? `${label} · ${snippet}` : label;
            btn.append(span);
            return btn;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `live-pill:${range.sessionId}:${phase}:${snippet ?? ""}`,
          },
        ),
      );
    } else {
      decorations.push(
        Decoration.widget(
          range.to,
          () => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "bb-doc-trace-chip";
            btn.setAttribute("data-open-session-id", range.sessionId);
            btn.setAttribute("data-selected", selected ? "true" : "false");
            btn.setAttribute(
              "aria-label",
              `追踪对话：${range.sentence.slice(0, 40)}`,
            );
            btn.title = runtime?.sessionTitle
              ? `追踪对话 · ${runtime.sessionTitle}`
              : "点击追踪对应对话";
            btn.textContent = "↗";
            return btn;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `trace-chip:${range.sessionId}:${selected ? "1" : "0"}`,
          },
        ),
      );
    }
  }

  if (normalizedQuery.length > 0) {
    doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return true;
      const lower = node.text.toLowerCase();
      let idx = lower.indexOf(normalizedQuery);
      while (idx !== -1) {
        decorations.push(
          Decoration.inline(pos + idx, pos + idx + normalizedQuery.length, {
            class: "bb-doc-search-hit",
          }),
        );
        idx = lower.indexOf(normalizedQuery, idx + normalizedQuery.length);
      }
      return false;
    });
  }

  return DecorationSet.create(doc, decorations);
}

export function createChronicleExtensions(args: {
  getContext: () => ChronicleDecorationContext;
  onToggleFold: (headingKey: string) => void;
  onOpenSession: (sessionId: string, openFullThread: boolean) => void;
  onTriggerAiShortcut: () => void;
}) {
  const chroniclePluginExtension = Extension.create({
    name: "chronicleDecorations",
    priority: 1000,

    addKeyboardShortcuts() {
      const triggerFromShortcut = ({
        editor,
      }: {
        editor: { view: { composing: boolean } };
      }) => {
        if (editor.view.composing) return false;
        args.onTriggerAiShortcut();
        return true;
      };
      return {
        "Mod-Enter": triggerFromShortcut,
        "Meta-Enter": triggerFromShortcut,
        "Ctrl-Enter": triggerFromShortcut,
      };
    },

    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: chronicleDecorationsPluginKey,
          props: {
            decorations(state) {
              return buildDecorations(state.doc, args.getContext());
            },
            handleDOMEvents: {
              mousedown(_view, event) {
                const target = event.target;
                if (!(target instanceof HTMLElement)) return false;
                if (
                  target.closest("[data-fold-key]") ||
                  target.closest("[data-open-session-id]")
                ) {
                  event.preventDefault();
                  return true;
                }
                return false;
              },
              click(_view, event) {
                const target = event.target;
                if (!(target instanceof HTMLElement)) return false;

                const foldTarget =
                  target.closest<HTMLElement>("[data-fold-key]");
                if (foldTarget) {
                  const key = foldTarget.getAttribute("data-fold-key");
                  if (key) {
                    event.preventDefault();
                    args.onToggleFold(key);
                    return true;
                  }
                }

                const openChip = target.closest<HTMLElement>(
                  "[data-open-session-id]",
                );
                if (openChip) {
                  const sessionId = openChip.getAttribute(
                    "data-open-session-id",
                  );
                  if (sessionId) {
                    event.preventDefault();
                    args.onOpenSession(
                      sessionId,
                      event.metaKey || event.ctrlKey,
                    );
                    return true;
                  }
                }

                const linkSpan =
                  target.closest<HTMLElement>("[data-session-id]");
                if (linkSpan) {
                  const sessionId = linkSpan.getAttribute("data-session-id");
                  const ctx = args.getContext();
                  if (
                    sessionId &&
                    (ctx.interactionMode === "read" ||
                      event.metaKey ||
                      event.ctrlKey)
                  ) {
                    event.preventDefault();
                    args.onOpenSession(
                      sessionId,
                      (event.metaKey || event.ctrlKey) && event.shiftKey,
                    );
                    return true;
                  }
                }
                return false;
              },
            },
          },
        }),
      ];
    },
  });

  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({
      placeholder:
        "自由记录需求与想法… Enter 换行，⌘ + Enter 将当前所有纯文本作为 Prompt 开启新会话",
    }),
    SessionLink,
    chroniclePluginExtension,
  ];
}
