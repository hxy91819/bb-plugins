import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Editor, getHTMLFromFragment, isNodeSelection } from "@tiptap/core";
import { BubbleMenuPlugin } from "@tiptap/extension-bubble-menu";
import { TextSelection } from "@tiptap/pm/state";
import {
  chronicleDecorationsPluginKey,
  collectAllUnlinkedPlainText,
  collectHeadingOutline,
  collectSessionLinkRanges,
  createChronicleExtensions,
  type ChronicleDecorationContext,
  type HeadingOutlineItem,
  type PendingPlainTextBundle,
  type PlainTextRange,
  type SessionLinkRangeInfo,
  type SessionRuntimeMeta,
} from "./extensions.js";
import { ensureChronicleStyles } from "../styles.js";
import { ChronicleIcon, cn } from "../ui.js";

export interface AiPromptTriggerPayload {
  prompt: string;
  headingTitle: string | null;
  ranges: PlainTextRange[];
}

interface ActiveSelectionMeta {
  from: number;
  to: number;
  text: string;
  headingTitle: string | null;
  existingSessionId: string | null;
  isRangeSelection: boolean;
}

interface ToolbarMarksState {
  h1: boolean;
  h2: boolean;
  h3: boolean;
  bold: boolean;
  italic: boolean;
  code: boolean;
  bulletList: boolean;
  taskList: boolean;
  blockquote: boolean;
}

const EMPTY_TOOLBAR_MARKS: ToolbarMarksState = {
  h1: false,
  h2: false,
  h3: false,
  bold: false,
  italic: false,
  code: false,
  bulletList: false,
  taskList: false,
  blockquote: false,
};

const EMPTY_PLAIN_TEXT: PendingPlainTextBundle = {
  ranges: [],
  prompt: "",
  headingTitle: null,
  blockCount: 0,
};

function serializeEditorHtml(editor: Editor): string {
  return getHTMLFromFragment(editor.state.doc.content, editor.schema);
}

function readToolbarMarks(editor: Editor): ToolbarMarksState {
  return {
    h1: editor.isActive("heading", { level: 1 }),
    h2: editor.isActive("heading", { level: 2 }),
    h3: editor.isActive("heading", { level: 3 }),
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    code: editor.isActive("code"),
    bulletList: editor.isActive("bulletList"),
    taskList: editor.isActive("taskList"),
    blockquote: editor.isActive("blockquote"),
  };
}

export interface ChronicleRichEditorProps {
  projectId: string;
  contentHtml: string;
  collapsedHeadingKeys: ReadonlySet<string>;
  selectedSessionId: string | null;
  searchQuery: string;
  interactionMode: "edit" | "read";
  runtimeBySessionId: ReadonlyMap<string, SessionRuntimeMeta>;
  aiRunning: boolean;
  onChangeHtml: (nextHtml: string, options?: { immediate?: boolean }) => void;
  onToggleFold: (headingKey: string) => void;
  onOpenSession: (sessionId: string, openFullThread: boolean) => void;
  onTriggerAiPrompt: (
    payload: AiPromptTriggerPayload,
  ) => Promise<{ sessionId: string; createdAt: number } | null>;
  onEmptyPlainText?: () => void;
  onOutlineChange?: (items: HeadingOutlineItem[]) => void;
  onLinksChange?: (links: SessionLinkRangeInfo[]) => void;
  onEditorReady?: (editor: Editor | null) => void;
}

function resolveHeadingBeforePos(editor: Editor, pos: number): string | null {
  let heading: string | null = null;
  editor.state.doc.forEach((node, offset) => {
    if (offset > pos) return;
    if (node.type.name === "heading" && node.attrs.level === 2) {
      const text = node.textContent.trim();
      if (text) heading = text;
    }
  });
  return heading;
}

function resolveSelectionMeta(editor: Editor): ActiveSelectionMeta | null {
  const { state } = editor;
  const { selection } = state;

  const ranges = collectSessionLinkRanges(state.doc);
  const containingLink = ranges.find(
    (range) => selection.from >= range.from && selection.to <= range.to,
  );

  if (!selection.empty) {
    const selectedText = state.doc
      .textBetween(selection.from, selection.to, "\n")
      .trim();
    if (!selectedText) return null;
    return {
      from: selection.from,
      to: selection.to,
      text: selectedText,
      headingTitle: resolveHeadingBeforePos(editor, selection.from),
      existingSessionId: containingLink?.sessionId ?? null,
      isRangeSelection: true,
    };
  }

  if (containingLink) {
    return {
      from: containingLink.from,
      to: containingLink.to,
      text: containingLink.sentence.trim(),
      headingTitle: containingLink.headingTitle,
      existingSessionId: containingLink.sessionId,
      isRangeSelection: false,
    };
  }

  return null;
}

export function ChronicleRichEditor({
  projectId,
  contentHtml,
  collapsedHeadingKeys,
  selectedSessionId,
  searchQuery,
  interactionMode,
  runtimeBySessionId,
  aiRunning,
  onChangeHtml,
  onToggleFold,
  onOpenSession,
  onTriggerAiPrompt,
  onEmptyPlainText,
  onOutlineChange,
  onLinksChange,
  onEditorReady,
}: ChronicleRichEditorProps) {
  const editorHostRef = useRef<HTMLDivElement>(null);
  const bubbleMenuRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const lastEmittedHtmlRef = useRef<string>(contentHtml);
  const initialContentRef = useRef<string>(contentHtml);
  const submittingRef = useRef(false);

  const contextRef = useRef<ChronicleDecorationContext>({
    collapsedHeadingKeys,
    selectedSessionId,
    searchQuery,
    interactionMode,
    runtimeBySessionId,
  });
  const onChangeHtmlRef = useRef(onChangeHtml);
  const onToggleFoldRef = useRef(onToggleFold);
  const onOpenSessionRef = useRef(onOpenSession);
  const onTriggerAiRef = useRef(onTriggerAiPrompt);
  const onEmptyPlainTextRef = useRef(onEmptyPlainText);
  const onOutlineChangeRef = useRef(onOutlineChange);
  const onLinksChangeRef = useRef(onLinksChange);
  const onEditorReadyRef = useRef(onEditorReady);

  const [selectionMeta, setSelectionMeta] =
    useState<ActiveSelectionMeta | null>(null);
  const [pendingPlainText, setPendingPlainText] =
    useState<PendingPlainTextBundle>(EMPTY_PLAIN_TEXT);
  const [toolbarMarks, setToolbarMarks] =
    useState<ToolbarMarksState>(EMPTY_TOOLBAR_MARKS);

  const applySessionLinkToRanges = useCallback(
    (
      editor: Editor,
      ranges: readonly PlainTextRange[],
      sessionId: string,
      createdAt: number,
    ) => {
      const markType = editor.schema.marks.sessionLink;
      if (!markType) return;
      const mark = markType.create({ sessionId, createdAt });
      const { tr } = editor.state;
      const maxPos = tr.doc.content.size;
      let lastTo = -1;

      for (const range of ranges) {
        const safeFrom = Math.max(0, Math.min(range.from, maxPos));
        const safeTo = Math.max(safeFrom, Math.min(range.to, maxPos));
        if (safeTo > safeFrom) {
          tr.addMark(safeFrom, safeTo, mark);
          lastTo = safeTo;
        }
      }

      if (lastTo >= 0) {
        tr.setSelection(TextSelection.near(tr.doc.resolve(lastTo)));
        tr.setStoredMarks([]);
        editor.view.dispatch(tr);

        const updatedHtml = serializeEditorHtml(editor);
        lastEmittedHtmlRef.current = updatedHtml;
        onChangeHtmlRef.current(updatedHtml, { immediate: true });
        setPendingPlainText(collectAllUnlinkedPlainText(editor.state.doc));
        setSelectionMeta(resolveSelectionMeta(editor));
        onLinksChangeRef.current?.(collectSessionLinkRanges(editor.state.doc));
        onOutlineChangeRef.current?.(
          collectHeadingOutline(
            editor.state.doc,
            contextRef.current.collapsedHeadingKeys,
            contextRef.current.runtimeBySessionId,
          ),
        );
      }
    },
    [],
  );

  const runAiOnAllPlainText = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    if (submittingRef.current) return;

    const collected = collectAllUnlinkedPlainText(editor.state.doc);
    if (collected.ranges.length === 0 || !collected.prompt) {
      onEmptyPlainTextRef.current?.();
      return;
    }

    submittingRef.current = true;
    try {
      const result = await onTriggerAiRef.current({
        prompt: collected.prompt,
        headingTitle: collected.headingTitle,
        ranges: collected.ranges,
      });
      if (!result) return;

      const currentEditor = editorRef.current;
      if (!currentEditor || currentEditor.isDestroyed) return;
      applySessionLinkToRanges(
        currentEditor,
        collected.ranges,
        result.sessionId,
        result.createdAt,
      );
    } finally {
      submittingRef.current = false;
    }
  }, [applySessionLinkToRanges]);

  const runAiOnCurrentSelection = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    if (submittingRef.current) return;

    const meta = resolveSelectionMeta(editor);
    if (!meta || !meta.isRangeSelection) {
      await runAiOnAllPlainText();
      return;
    }
    if (meta.existingSessionId) {
      onOpenSessionRef.current(meta.existingSessionId, false);
      return;
    }

    const ranges: PlainTextRange[] = [
      { from: meta.from, to: meta.to, text: meta.text },
    ];
    submittingRef.current = true;
    try {
      const result = await onTriggerAiRef.current({
        prompt: meta.text,
        headingTitle: meta.headingTitle,
        ranges,
      });
      if (!result) return;

      const currentEditor = editorRef.current;
      if (!currentEditor || currentEditor.isDestroyed) return;
      applySessionLinkToRanges(
        currentEditor,
        ranges,
        result.sessionId,
        result.createdAt,
      );
    } finally {
      submittingRef.current = false;
    }
  }, [applySessionLinkToRanges, runAiOnAllPlainText]);

  const runAiShortcutRef = useRef(runAiOnAllPlainText);

  useLayoutEffect(() => {
    contextRef.current = {
      collapsedHeadingKeys,
      selectedSessionId,
      searchQuery,
      interactionMode,
      runtimeBySessionId,
    };
    onChangeHtmlRef.current = onChangeHtml;
    onToggleFoldRef.current = onToggleFold;
    onOpenSessionRef.current = onOpenSession;
    onTriggerAiRef.current = onTriggerAiPrompt;
    onEmptyPlainTextRef.current = onEmptyPlainText;
    onOutlineChangeRef.current = onOutlineChange;
    onLinksChangeRef.current = onLinksChange;
    onEditorReadyRef.current = onEditorReady;
    runAiShortcutRef.current = runAiOnAllPlainText;
  });

  useEffect(() => {
    ensureChronicleStyles();
    const element = editorHostRef.current;
    if (!element) return;

    const editor = new Editor({
      element,
      editable: contextRef.current.interactionMode === "edit",
      content: initialContentRef.current,
      extensions: createChronicleExtensions({
        getContext: () => contextRef.current,
        onToggleFold: (key) => onToggleFoldRef.current(key),
        onOpenSession: (sessionId, openFull) =>
          onOpenSessionRef.current(sessionId, openFull),
        onTriggerAiShortcut: () => {
          void runAiShortcutRef.current();
        },
      }),
      onUpdate: ({ editor: activeEditor }) => {
        const html = serializeEditorHtml(activeEditor);
        lastEmittedHtmlRef.current = html;
        onChangeHtmlRef.current(html);
        setPendingPlainText(collectAllUnlinkedPlainText(activeEditor.state.doc));
        setSelectionMeta(resolveSelectionMeta(activeEditor));
        setToolbarMarks(readToolbarMarks(activeEditor));
        onLinksChangeRef.current?.(
          collectSessionLinkRanges(activeEditor.state.doc),
        );
        onOutlineChangeRef.current?.(
          collectHeadingOutline(
            activeEditor.state.doc,
            contextRef.current.collapsedHeadingKeys,
            contextRef.current.runtimeBySessionId,
          ),
        );
      },
      onSelectionUpdate: ({ editor: activeEditor }) => {
        setSelectionMeta(resolveSelectionMeta(activeEditor));
        setToolbarMarks(readToolbarMarks(activeEditor));
      },
    });

    editorRef.current = editor;
    onEditorReadyRef.current?.(editor);
    setPendingPlainText(collectAllUnlinkedPlainText(editor.state.doc));
    setSelectionMeta(resolveSelectionMeta(editor));
    onLinksChangeRef.current?.(collectSessionLinkRanges(editor.state.doc));
    onOutlineChangeRef.current?.(
      collectHeadingOutline(
        editor.state.doc,
        contextRef.current.collapsedHeadingKeys,
        contextRef.current.runtimeBySessionId,
      ),
    );

    if (bubbleMenuRef.current) {
      editor.registerPlugin(
        BubbleMenuPlugin({
          pluginKey: "chronicleBubbleMenu",
          editor,
          element: bubbleMenuRef.current,
          updateDelay: 100,
          appendTo: () => element.parentElement ?? document.body,
          options: { placement: "top", offset: 10 },
          shouldShow: ({ editor: bubbleEditor, state, from, to }) => {
            if (!bubbleEditor.isEditable || state.selection.empty) return false;
            if (isNodeSelection(state.selection)) return false;
            return state.doc.textBetween(from, to).trim().length > 0;
          },
        }),
      );
    }

    return () => {
      onEditorReadyRef.current?.(null);
      editorRef.current = null;
      editor.destroy();
    };
  }, [projectId]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const shouldEdit = interactionMode === "edit";
    if (editor.isEditable !== shouldEdit) {
      editor.setEditable(shouldEdit, false);
    }
    editor.view.dispatch(
      editor.state.tr.setMeta(chronicleDecorationsPluginKey, true),
    );
    onOutlineChangeRef.current?.(
      collectHeadingOutline(
        editor.state.doc,
        collapsedHeadingKeys,
        runtimeBySessionId,
      ),
    );
  }, [
    collapsedHeadingKeys,
    interactionMode,
    runtimeBySessionId,
    searchQuery,
    selectedSessionId,
  ]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    if (contentHtml === lastEmittedHtmlRef.current) return;
    const currentHtml = serializeEditorHtml(editor);
    if (contentHtml === currentHtml) {
      lastEmittedHtmlRef.current = contentHtml;
      return;
    }
    lastEmittedHtmlRef.current = contentHtml;
    editor.commands.setContent(contentHtml, { emitUpdate: false });
    setPendingPlainText(collectAllUnlinkedPlainText(editor.state.doc));
    onLinksChangeRef.current?.(collectSessionLinkRanges(editor.state.doc));
    onOutlineChangeRef.current?.(
      collectHeadingOutline(
        editor.state.doc,
        contextRef.current.collapsedHeadingKeys,
        contextRef.current.runtimeBySessionId,
      ),
    );
  }, [contentHtml]);

  const activeLinkedMeta = selectionMeta?.existingSessionId
    ? runtimeBySessionId.get(selectionMeta.existingSessionId)
    : null;

  const unlinkCurrentSession = () => {
    const current = editorRef.current;
    const targetSessionId = selectionMeta?.existingSessionId;
    if (!current || !targetSessionId) return;
    const markType = current.schema.marks.sessionLink;
    if (!markType) return;
    const allRanges = collectSessionLinkRanges(current.state.doc).filter(
      (range) => range.sessionId === targetSessionId,
    );
    if (allRanges.length === 0) return;
    const { tr } = current.state;
    for (const range of allRanges) {
      tr.removeMark(range.from, range.to, markType);
    }
    current.view.dispatch(tr);
  };

  const hasPendingPlainText = pendingPlainText.ranges.length > 0;

  return (
    <div
      className="bb-chronicle-editor relative flex min-h-0 flex-1 flex-col"
      data-interaction-mode={interactionMode}
    >
      {interactionMode === "edit" ? (
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-6 py-1.5 backdrop-blur-xs md:px-10">
          <div className="flex flex-wrap items-center gap-0.5 text-xs">
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current
                  ?.chain()
                  .focus()
                  .toggleHeading({ level: 1 })
                  .run()
              }
              className={cn(
                "rounded px-2 py-1 font-semibold transition-colors hover:bg-muted",
                toolbarMarks.h1
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="大标题 H1"
            >
              H1
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current
                  ?.chain()
                  .focus()
                  .toggleHeading({ level: 2 })
                  .run()
              }
              className={cn(
                "rounded px-2 py-1 font-semibold transition-colors hover:bg-muted",
                toolbarMarks.h2
                  ? "bg-primary/12 text-primary"
                  : "text-muted-foreground",
              )}
              title="功能模块标题 H2（自动支持折叠）"
            >
              H2 模块
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current
                  ?.chain()
                  .focus()
                  .toggleHeading({ level: 3 })
                  .run()
              }
              className={cn(
                "rounded px-1.5 py-1 font-medium transition-colors hover:bg-muted",
                toolbarMarks.h3
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="小标题 H3"
            >
              H3
            </button>
            <span className="mx-1 h-3.5 w-px bg-border/80" />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleBold().run()
              }
              className={cn(
                "rounded px-2 py-1 font-bold transition-colors hover:bg-muted",
                toolbarMarks.bold
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="加粗"
            >
              B
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleItalic().run()
              }
              className={cn(
                "rounded px-2 py-1 italic transition-colors hover:bg-muted",
                toolbarMarks.italic
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="斜体"
            >
              I
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleCode().run()
              }
              className={cn(
                "rounded px-1.5 py-1 font-mono transition-colors hover:bg-muted",
                toolbarMarks.code
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="行内代码"
            >
              {"<>"}
            </button>
            <span className="mx-1 h-3.5 w-px bg-border/80" />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleBulletList().run()
              }
              className={cn(
                "rounded px-2 py-1 transition-colors hover:bg-muted",
                toolbarMarks.bulletList
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="无序列表"
            >
              • 列表
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleTaskList().run()
              }
              className={cn(
                "rounded px-2 py-1 transition-colors hover:bg-muted",
                toolbarMarks.taskList
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="待办清单"
            >
              ☑ 待办
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editorRef.current?.chain().focus().toggleBlockquote().run()
              }
              className={cn(
                "rounded px-2 py-1 transition-colors hover:bg-muted",
                toolbarMarks.blockquote
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground",
              )}
              title="引用"
            >
              引用
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            {selectionMeta?.existingSessionId ? (
              <div className="flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/8 px-2 py-0.5 text-xs">
                <span className="max-w-[160px] truncate text-foreground">
                  {activeLinkedMeta?.sessionTitle ?? "已关联对话"}
                </span>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    onOpenSession(
                      selectionMeta.existingSessionId as string,
                      false,
                    )
                  }
                  className="font-medium text-primary hover:underline"
                >
                  打开对话 ↗
                </button>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={unlinkCurrentSession}
                  className="text-muted-foreground hover:text-destructive"
                  title="仅解除超链接，保留文档文字"
                >
                  断开
                </button>
              </div>
            ) : null}

            <button
              type="button"
              disabled={!hasPendingPlainText || aiRunning}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void runAiOnAllPlainText()}
              data-testid="chronicle-toolbar-run-ai"
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                hasPendingPlainText && !aiRunning
                  ? "bg-primary/12 text-primary hover:bg-primary/20"
                  : "cursor-not-allowed bg-muted/50 text-muted-foreground/60",
              )}
              title="将文档中所有未关联会话的纯文本汇总为 Prompt 开启新会话 (⌘/Ctrl + Enter)"
            >
              <ChronicleIcon name="Zap" className="size-3.5" />
              {aiRunning
                ? "正在开启新会话…"
                : hasPendingPlainText
                  ? `发送纯文本开会话 (${pendingPlainText.blockCount} 段 · ⌘↵)`
                  : "⌘↵ 发送纯文本开会话"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="mx-auto w-full max-w-[820px] flex-1 px-6 py-8 md:px-10 md:py-10">
        <div
          ref={bubbleMenuRef}
          data-testid="chronicle-bubble-menu"
          className="z-30 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
          style={{ visibility: "hidden", position: "absolute" }}
        >
          {selectionMeta?.existingSessionId ? (
            <>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  onOpenSession(
                    selectionMeta.existingSessionId as string,
                    false,
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-1 font-medium text-primary hover:bg-primary/20"
              >
                <ChronicleIcon name="ArrowUpRight" className="size-3.5" />
                打开对话
              </button>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={unlinkCurrentSession}
                className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                断开链接
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={aiRunning}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void runAiOnCurrentSelection()}
              data-testid="chronicle-bubble-run-ai"
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:opacity-90"
            >
              <ChronicleIcon name="Zap" className="size-3.5" />
              用选中内容开会话
            </button>
          )}
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              editorRef.current
                ?.chain()
                .focus()
                .toggleHeading({ level: 2 })
                .run()
            }
            className="rounded px-1.5 py-1 font-semibold hover:bg-muted"
          >
            H2
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              editorRef.current?.chain().focus().toggleBold().run()
            }
            className="rounded px-1.5 py-1 font-bold hover:bg-muted"
          >
            B
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              editorRef.current?.chain().focus().toggleItalic().run()
            }
            className="rounded px-1.5 py-1 italic hover:bg-muted"
          >
            I
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              editorRef.current?.chain().focus().toggleCode().run()
            }
            className="rounded px-1.5 py-1 font-mono hover:bg-muted"
          >
            {"<>"}
          </button>
        </div>

        <div
          ref={editorHostRef}
          data-testid="chronicle-rich-editor-surface"
          className="min-h-[62vh]"
        />
      </div>
    </div>
  );
}
