import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRpc,
  type PluginNavPanelProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import {
  CHRONICLE_PANEL_PATH,
  chronicleRpcContract,
} from "../shared/contract.js";
import { extractHandoffSourceThreadId } from "../shared/doc-html.js";
import {
  ChronicleRichEditor,
  type AiPromptTriggerPayload,
} from "./editor/ChronicleRichEditor.js";
import type {
  HeadingOutlineItem,
  SessionLinkRangeInfo,
  SessionRuntimeMeta,
} from "./editor/extensions.js";
import {
  SessionTraceDrawer,
  type SelectedSessionTrace,
} from "./SessionTraceDrawer.js";
import { ChronicleButton, ChronicleIcon, cn, isNonImeKey } from "./ui.js";

const SAVE_DEBOUNCE_MS = 450;
const NOTICE_TIMEOUT_MS = 3_600;

interface InlineNotice {
  tone: "info" | "success" | "warning" | "error";
  text: string;
}

export function parseProjectIdFromSubPath(subPath: string): string | null {
  const firstSegment = subPath.split("/").filter(Boolean)[0];
  if (!firstSegment) return null;
  try {
    return decodeURIComponent(firstSegment);
  } catch {
    return firstSegment;
  }
}

function parseSessionIdFromSubPath(subPath: string): string | null {
  const secondSegment = subPath.split("/").filter(Boolean)[1];
  if (secondSegment) {
    try {
      return decodeURIComponent(secondSegment);
    } catch {
      return secondSegment;
    }
  }
  if (typeof window !== "undefined" && window.location?.search) {
    return new URLSearchParams(window.location.search).get("session");
  }
  return null;
}

export function orderChronicleProjects<
  T extends { id: string; isPersonal?: boolean },
>(projects: readonly T[]): T[] {
  const workspaceProjects = projects.filter((project) => !project.isPersonal);
  const personalProjects = projects.filter((project) => project.isPersonal);
  return [...workspaceProjects, ...personalProjects];
}

function runtimeFromSidebarThread(
  thread: PluginSidebarThread | undefined,
  isRecentlySpawned: boolean,
): SessionRuntimeMeta {
  if (!thread) {
    if (isRecentlySpawned) {
      return {
        phase: "starting",
        statusLabel: "准备环境中",
        liveSnippet: null,
        sessionTitle: null,
        createdAt: Date.now(),
      };
    }
    return {
      phase: "idle",
      statusLabel: null,
      liveSnippet: null,
      sessionTitle: null,
      createdAt: null,
    };
  }
  if (thread.hasPendingInteraction) {
    return {
      phase: "waiting-input",
      statusLabel: "等待确认",
      liveSnippet: null,
      sessionTitle: thread.displayTitle,
      createdAt: thread.createdAt,
    };
  }
  if (thread.status === "error") {
    return {
      phase: "error",
      statusLabel: "执行出错",
      liveSnippet: null,
      sessionTitle: thread.displayTitle,
      createdAt: thread.createdAt,
    };
  }
  if (
    thread.runtimeStatus === "provisioning" ||
    thread.runtimeStatus === "waiting-for-host" ||
    thread.status === "starting" ||
    thread.status === "pending"
  ) {
    return {
      phase: "starting",
      statusLabel: "准备环境中",
      liveSnippet: null,
      sessionTitle: thread.displayTitle,
      createdAt: thread.createdAt,
    };
  }
  if (thread.status === "active" || thread.status === "stopping") {
    const activeParts: string[] = [];
    if (thread.activity.backgroundAgents > 0) {
      activeParts.push(`${thread.activity.backgroundAgents} 子代理`);
    }
    if (thread.activity.backgroundCommands > 0) {
      activeParts.push(`${thread.activity.backgroundCommands} 命令运行`);
    }
    return {
      phase: "streaming",
      statusLabel: "大模型输出中",
      liveSnippet: activeParts.length > 0 ? activeParts.join(" · ") : null,
      sessionTitle: thread.displayTitle,
      createdAt: thread.createdAt,
    };
  }
  return {
    phase: "idle",
    statusLabel: null,
    liveSnippet: null,
    sessionTitle: thread.displayTitle,
    createdAt: thread.createdAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ProjectChronicleView({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof chronicleRpcContract>();
  const navigate = useBbNavigate();

  const sidebarState = useSidebarThreads({
    experimental_lifecycles: ["active", "archived"],
  });
  const orderedProjects = useMemo(
    () => orderChronicleProjects(sidebarState.projects),
    [sidebarState.projects],
  );

  const requestedProjectId = parseProjectIdFromSubPath(subPath);
  const requestedSessionId = parseSessionIdFromSubPath(subPath);

  const activeProjectId = useMemo(() => {
    if (
      requestedProjectId &&
      orderedProjects.some((project) => project.id === requestedProjectId)
    ) {
      return requestedProjectId;
    }
    if (requestedProjectId && sidebarState.status === "loading") {
      return requestedProjectId;
    }
    return orderedProjects[0]?.id ?? null;
  }, [orderedProjects, requestedProjectId, sidebarState.status]);

  const docQuery = useRpcQuery({
    contract: chronicleRpcContract,
    method: "getProjectDocument",
    input: { projectId: activeProjectId ?? "" },
    enabled: activeProjectId !== null,
  });

  const activeDocument = docQuery.data ?? null;

  const [interactionMode, setInteractionMode] = useState<"edit" | "read">(
    "edit",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [aiRunning, setAiRunning] = useState(false);
  const [notice, setNotice] = useState<InlineNotice | null>(null);
  const [recentlySpawnedIds, setRecentlySpawnedIds] = useState<string[]>([]);
  const [outlineItems, setOutlineItems] = useState<HeadingOutlineItem[]>([]);
  const [sessionLinks, setSessionLinks] = useState<SessionLinkRangeInfo[]>([]);
  const [localCollapsedState, setLocalCollapsedState] = useState<{
    projectId: string | null;
    keys: string[] | null;
  }>({ projectId: activeProjectId, keys: null });
  const editorRef = useRef<Editor | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((next: InlineNotice) => {
    setNotice(next);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, NOTICE_TIMEOUT_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const scopeKey = `${activeProjectId ?? ""}:${requestedSessionId ?? ""}`;
  const [selectionState, setSelectionState] = useState<{
    scopeKey: string;
    sessionId: string | null;
  }>({ scopeKey, sessionId: requestedSessionId });
  const selectedSessionId = useMemo(() => {
    const current =
      selectionState.scopeKey === scopeKey
        ? selectionState.sessionId
        : requestedSessionId;
    if (!current) return null;
    if (sessionLinks.some((link) => link.sessionId === current)) {
      return current;
    }
    const linkedIds = new Set(sessionLinks.map((link) => link.sessionId));
    let resolved = current;
    for (let hop = 0; hop < 6; hop += 1) {
      const successor = sidebarState.threads.find(
        (thread) =>
          extractHandoffSourceThreadId(thread) === resolved &&
          thread.id !== resolved,
      );
      if (!successor) break;
      resolved = successor.id;
      if (linkedIds.has(resolved)) {
        return resolved;
      }
    }
    return current;
  }, [
    requestedSessionId,
    scopeKey,
    selectionState.scopeKey,
    selectionState.sessionId,
    sessionLinks,
    sidebarState.threads,
  ]);
  const setSelectedSessionId = useCallback(
    (sessionId: string | null) => {
      setSelectionState({ scopeKey, sessionId });
    },
    [scopeKey],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [activeProjectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isNonImeKey(event, "Escape")) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (selectedSessionId !== null) {
        setSelectedSessionId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedSessionId, setSelectedSessionId]);

  const collapsedHeadingKeyList = useMemo(() => {
    if (
      localCollapsedState.projectId === activeProjectId &&
      localCollapsedState.keys !== null
    ) {
      return localCollapsedState.keys;
    }
    return docQuery.data?.collapsedHeadingKeys ?? [];
  }, [
    activeProjectId,
    docQuery.data?.collapsedHeadingKeys,
    localCollapsedState.keys,
    localCollapsedState.projectId,
  ]);

  const collapsedHeadingKeys = useMemo(
    () => new Set(collapsedHeadingKeyList),
    [collapsedHeadingKeyList],
  );

  const threadById = useMemo(() => {
    const map = new Map<string, PluginSidebarThread>();
    for (const thread of sidebarState.threads) {
      map.set(thread.id, thread);
    }
    return map;
  }, [sidebarState.threads]);

  const recentlySpawnedSet = useMemo(
    () => new Set(recentlySpawnedIds),
    [recentlySpawnedIds],
  );

  const runtimeBySessionId = useMemo(() => {
    const map = new Map<string, SessionRuntimeMeta>();
    for (const link of sessionLinks) {
      map.set(
        link.sessionId,
        runtimeFromSidebarThread(
          threadById.get(link.sessionId),
          recentlySpawnedSet.has(link.sessionId),
        ),
      );
    }
    for (const id of recentlySpawnedIds) {
      if (!map.has(id)) {
        map.set(id, runtimeFromSidebarThread(threadById.get(id), true));
      }
    }
    return map;
  }, [recentlySpawnedIds, recentlySpawnedSet, sessionLinks, threadById]);

  const liveRunningSessionIds = useMemo(() => {
    const active: string[] = [];
    for (const [sessionId, meta] of runtimeBySessionId.entries()) {
      if (
        meta.phase === "starting" ||
        meta.phase === "streaming" ||
        meta.phase === "waiting-input"
      ) {
        active.push(sessionId);
      }
    }
    return active;
  }, [runtimeBySessionId]);

  const allCollapsed = useMemo(() => {
    if (outlineItems.length === 0) return false;
    return outlineItems.every((item) => collapsedHeadingKeys.has(item.key));
  }, [collapsedHeadingKeys, outlineItems]);

  const selectedTrace: SelectedSessionTrace | null = useMemo(() => {
    if (!selectedSessionId) return null;
    const matches = sessionLinks.filter(
      (link) => link.sessionId === selectedSessionId,
    );
    if (matches.length > 0) {
      const first = matches[0]!;
      return {
        sessionId: first.sessionId,
        sentence: matches.map((item) => item.sentence).join(" "),
        headingTitle: first.headingTitle,
        createdAt: first.createdAt,
      };
    }
    const thread = threadById.get(selectedSessionId);
    return {
      sessionId: selectedSessionId,
      sentence: thread?.displayTitle ?? "关联会话",
      headingTitle: "项目文档",
      createdAt: thread?.createdAt ?? null,
    };
  }, [selectedSessionId, sessionLinks, threadById]);

  const switchProject = useCallback(
    (projectId: string) => {
      navigate.toPluginPanel(CHRONICLE_PANEL_PATH, { subPath: projectId });
    },
    [navigate],
  );

  const handleChangeHtml = useCallback(
    (nextHtml: string, options?: { immediate?: boolean }) => {
      if (!activeProjectId) return;
      setSaveState("saving");
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      const persistNow = () => {
        void rpc
          .call("saveProjectDocument", {
            projectId: activeProjectId,
            contentHtml: nextHtml,
          })
          .then(() => {
            setSaveState("saved");
          })
          .catch((error: unknown) => {
            setSaveState("saved");
            showNotice({
              tone: "error",
              text: `保存项目文档失败：${errorMessage(error)}`,
            });
          });
      };

      if (options?.immediate) {
        persistNow();
        return;
      }

      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        persistNow();
      }, SAVE_DEBOUNCE_MS);
    },
    [activeProjectId, rpc, showNotice],
  );

  const persistCollapsedKeys = useCallback(
    (nextKeys: string[]) => {
      if (!activeProjectId) return;
      setLocalCollapsedState({ projectId: activeProjectId, keys: nextKeys });
      void rpc
        .call("setCollapsedHeadings", {
          projectId: activeProjectId,
          collapsedHeadingKeys: nextKeys,
        })
        .catch((error: unknown) => {
          showNotice({
            tone: "error",
            text: `保存折叠状态失败：${errorMessage(error)}`,
          });
        });
    },
    [activeProjectId, rpc, showNotice],
  );

  const handleToggleFold = useCallback(
    (headingKey: string) => {
      const next = new Set(collapsedHeadingKeyList);
      if (next.has(headingKey)) next.delete(headingKey);
      else next.add(headingKey);
      persistCollapsedKeys([...next]);
    },
    [collapsedHeadingKeyList, persistCollapsedKeys],
  );

  const handleToggleAllCollapsed = useCallback(() => {
    if (allCollapsed) {
      persistCollapsedKeys([]);
    } else {
      persistCollapsedKeys(outlineItems.map((item) => item.key));
    }
  }, [allCollapsed, outlineItems, persistCollapsedKeys]);

  const handleOpenSession = useCallback(
    (sessionId: string, openFullThread: boolean) => {
      if (openFullThread) {
        navigate.toThread(sessionId);
        return;
      }
      setSelectedSessionId(sessionId);
    },
    [navigate, setSelectedSessionId],
  );

  const handleTriggerAiPrompt = useCallback(
    async (
      payload: AiPromptTriggerPayload,
    ): Promise<{ sessionId: string; createdAt: number } | null> => {
      if (!activeProjectId) return null;
      setAiRunning(true);
      try {
        const res = await rpc.call("spawnSessionForSentence", {
          projectId: activeProjectId,
          prompt: payload.prompt,
          headingTitle: payload.headingTitle ?? undefined,
        });
        if (!res.threadId) {
          showNotice({
            tone: "warning",
            text: `未能启动会话：${res.spawnError ?? "请先为项目配置默认 Agent 与环境"}`,
          });
          return null;
        }
        const newThreadId = res.threadId;
        setRecentlySpawnedIds((prev) =>
          prev.includes(newThreadId) ? prev : [...prev, newThreadId],
        );
        setSelectedSessionId(newThreadId);
        return { sessionId: newThreadId, createdAt: res.createdAt };
      } catch (error) {
        showNotice({
          tone: "error",
          text: `开启新会话失败：${errorMessage(error)}`,
        });
        return null;
      } finally {
        setAiRunning(false);
      }
    },
    [activeProjectId, rpc, setSelectedSessionId, showNotice],
  );

  const handleEmptyPlainText = useCallback(() => {
    showNotice({
      tone: "info",
      text: "当前文档中没有未发送的纯文本，写下内容后按 ⌘ + Enter 开启新会话",
    });
  }, [showNotice]);

  const handleSyncExternalSessions = useCallback(async () => {
    if (!activeProjectId) return;
    try {
      const res = await rpc.call("syncThreadsIntoDocument", {
        projectId: activeProjectId,
      });
      void docQuery.refetch();
      if (res.addedCount > 0) {
        showNotice({
          tone: "success",
          text: `已按功能模块归档 ${res.addedCount} 条新会话到文档`,
        });
      } else {
        showNotice({
          tone: "info",
          text: "当前项目的会话已全部同步到文档中",
        });
      }
    } catch (error) {
      showNotice({
        tone: "error",
        text: `同步会话失败：${errorMessage(error)}`,
      });
    }
  }, [activeProjectId, docQuery, rpc, showNotice]);

  const insertNewModuleHeading = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const endPos = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt(endPos, "<h2>新功能模块</h2><p></p>")
      .focus("end")
      .run();
  }, []);

  return (
    <div
      data-testid="project-chronicle-workspace"
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-background/95 px-4 py-2 backdrop-blur-xs md:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ChronicleIcon name="FileText" className="size-4" />
          </div>

          {orderedProjects.length > 0 && activeProjectId ? (
            <select
              aria-label="切换项目活文档"
              value={activeProjectId}
              onChange={(event) => switchProject(event.target.value)}
              className="max-w-[240px] truncate rounded-md border border-border/80 bg-muted/25 py-1 pl-2.5 pr-7 text-sm font-semibold text-foreground outline-none transition-colors hover:bg-muted/50 focus:border-primary/50"
            >
              {orderedProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-sm font-semibold text-foreground">
              项目文档
            </span>
          )}

          {activeProjectId ? (
            <span className="text-xs text-muted-foreground/75">
              {saveState === "saving" ? "保存中…" : "已自动保存"}
            </span>
          ) : null}

          {liveRunningSessionIds.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                const first = liveRunningSessionIds[0];
                if (first) setSelectedSessionId(first);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
            >
              <span
                className="inline-flex items-center gap-0.5"
                aria-hidden="true"
              >
                <span className="bb-chronicle-dot" />
                <span className="bb-chronicle-dot" />
                <span className="bb-chronicle-dot" />
              </span>
              {liveRunningSessionIds.length} 个对话输出中
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative flex items-center">
            <ChronicleIcon
              name="Search"
              className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
            />
            <input
              type="search"
              value={searchQuery}
              aria-label="搜索项目文档"
              placeholder="搜索文档…"
              onChange={(event) => setSearchQuery(event.target.value)}
              className="h-7 w-36 rounded-md border border-border/80 bg-muted/20 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/75 outline-none transition-all focus:w-48 focus:border-primary/50 focus:bg-background"
            />
          </div>

          <div
            role="group"
            aria-label="编辑与阅读模式切换"
            className="inline-flex rounded-md border border-border/80 bg-muted/25 p-0.5 text-xs"
          >
            <button
              type="button"
              onClick={() => setInteractionMode("edit")}
              className={cn(
                "rounded px-2 py-0.5 font-medium transition-colors",
                interactionMode === "edit"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              自由编辑
            </button>
            <button
              type="button"
              onClick={() => setInteractionMode("read")}
              className={cn(
                "rounded px-2 py-0.5 font-medium transition-colors",
                interactionMode === "read"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              阅读溯源
            </button>
          </div>

          <ChronicleButton
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={handleToggleAllCollapsed}
          >
            {allCollapsed ? "全部展开" : "全部折叠"}
          </ChronicleButton>

          <ChronicleButton
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground hover:text-foreground"
            onClick={() => void handleSyncExternalSessions()}
          >
            <ChronicleIcon name="RotateCcw" className="size-3.5" />
            同步会话
          </ChronicleButton>

          {interactionMode === "edit" ? (
            <ChronicleButton
              variant="outline"
              size="sm"
              className="gap-1"
              onClick={insertNewModuleHeading}
            >
              <ChronicleIcon name="Plus" className="size-3.5" />
              插模块
            </ChronicleButton>
          ) : null}
        </div>
      </header>

      {notice ? (
        <div
          role="status"
          className={cn(
            "flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-xs md:px-6",
            notice.tone === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive"
              : notice.tone === "warning"
                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : notice.tone === "success"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border/60 bg-muted/40 text-muted-foreground",
          )}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100"
          >
            <ChronicleIcon name="X" className="size-3.5" />
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="min-h-0 flex-1 overflow-y-auto">
          {activeProjectId === null ||
          (docQuery.isLoading && !activeDocument) ? (
            <div className="mx-auto max-w-[820px] px-6 py-10 text-sm text-muted-foreground">
              正在加载项目活文档…
            </div>
          ) : activeDocument ? (
            <ChronicleRichEditor
              key={activeProjectId}
              projectId={activeProjectId}
              contentHtml={activeDocument.contentHtml}
              collapsedHeadingKeys={collapsedHeadingKeys}
              selectedSessionId={selectedSessionId}
              searchQuery={searchQuery}
              interactionMode={interactionMode}
              runtimeBySessionId={runtimeBySessionId}
              aiRunning={aiRunning}
              onChangeHtml={handleChangeHtml}
              onToggleFold={handleToggleFold}
              onOpenSession={handleOpenSession}
              onTriggerAiPrompt={handleTriggerAiPrompt}
              onEmptyPlainText={handleEmptyPlainText}
              onOutlineChange={setOutlineItems}
              onLinksChange={setSessionLinks}
              onEditorReady={(instance) => {
                editorRef.current = instance;
              }}
            />
          ) : null}
        </main>

        {selectedTrace ? (
          <SessionTraceDrawer
            trace={selectedTrace}
            runtime={
              runtimeBySessionId.get(selectedTrace.sessionId) ?? {
                phase: "idle",
                statusLabel: null,
                liveSnippet: null,
                sessionTitle: null,
                createdAt: selectedTrace.createdAt,
              }
            }
            onClose={() => setSelectedSessionId(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
