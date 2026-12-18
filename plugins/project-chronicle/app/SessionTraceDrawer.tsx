import { ThreadChat, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { SessionRuntimeMeta } from "./editor/extensions.js";
import { ChronicleButton, ChronicleIcon } from "./ui.js";

export interface SelectedSessionTrace {
  sessionId: string;
  sentence: string;
  headingTitle: string;
  createdAt: number | null;
}

export interface SessionTraceDrawerProps {
  trace: SelectedSessionTrace;
  runtime: SessionRuntimeMeta;
  onClose: () => void;
}

export function SessionTraceDrawer({
  trace,
  runtime,
  onClose,
}: SessionTraceDrawerProps) {
  const navigate = useBbNavigate();
  const isLive =
    runtime.phase === "starting" ||
    runtime.phase === "streaming" ||
    runtime.phase === "waiting-input";

  return (
    <aside
      data-testid="chronicle-session-drawer"
      aria-label="关联会话对话"
      className="flex h-full min-h-0 w-full flex-col border-l border-border bg-background md:w-[48%] md:min-w-[400px] md:max-w-[680px]"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            <ChronicleIcon name="Layers" className="size-3 shrink-0" />
            <span className="max-w-[140px] truncate">{trace.headingTitle}</span>
          </span>
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {runtime.sessionTitle ?? trace.sentence}
          </span>
          {isLive ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary">
              <span
                className="inline-flex items-center gap-0.5"
                aria-hidden="true"
              >
                <span className="bb-chronicle-dot" />
                <span className="bb-chronicle-dot" />
                <span className="bb-chronicle-dot" />
              </span>
              {runtime.statusLabel ?? "输出中"}
            </span>
          ) : runtime.phase === "error" ? (
            <span className="shrink-0 rounded-full bg-destructive/12 px-2 py-0.5 text-xs font-medium text-destructive">
              执行出错
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <ChronicleButton
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground hover:text-foreground"
            onClick={() => navigate.toThread(trace.sessionId, { split: true })}
          >
            <ChronicleIcon name="PanelRight" className="size-3.5" />
            分屏
          </ChronicleButton>
          <ChronicleButton
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground hover:text-foreground"
            onClick={() => navigate.toThread(trace.sessionId)}
          >
            <ChronicleIcon name="ExternalLink" className="size-3.5" />
            全屏
          </ChronicleButton>
          <ChronicleButton
            variant="ghost"
            size="icon"
            aria-label="关闭对话面板"
            className="text-muted-foreground hover:text-foreground"
            onClick={onClose}
          >
            <ChronicleIcon name="X" className="size-4" />
          </ChronicleButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <ThreadChat
          key={trace.sessionId}
          threadId={trace.sessionId}
          variant="full"
          layout="contained"
          permissionPolicy="editable"
          className="h-full"
        />
      </div>
    </aside>
  );
}
