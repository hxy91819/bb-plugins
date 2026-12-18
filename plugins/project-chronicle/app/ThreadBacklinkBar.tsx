import {
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import {
  CHRONICLE_PANEL_PATH,
  chronicleRpcContract,
} from "../shared/contract.js";
import { ChronicleIcon } from "./ui.js";

export interface ThreadBacklinkBarProps {
  threadId: string;
}

export function ThreadBacklinkBar({ threadId }: ThreadBacklinkBarProps) {
  const navigate = useBbNavigate();
  const query = useRpcQuery({
    contract: chronicleRpcContract,
    method: "getThreadBacklink",
    input: { threadId },
    enabled: threadId.length > 0,
  });

  const backlink = query.data?.backlink ?? null;
  if (!backlink) return null;

  return (
    <div
      data-testid="chronicle-thread-backlink"
      className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <ChronicleIcon
          name="FileText"
          className="size-3.5 shrink-0 text-primary"
        />
        <span className="shrink-0 font-medium text-foreground">
          {backlink.headingTitle}
        </span>
        <span className="opacity-40">·</span>
        <span className="truncate">{backlink.sentence}</span>
      </div>
      <button
        type="button"
        onClick={() =>
          navigate.toPluginPanel(CHRONICLE_PANEL_PATH, {
            subPath: `${encodeURIComponent(backlink.projectId)}/${encodeURIComponent(backlink.sessionId)}`,
          })
        }
        className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-medium text-primary transition-colors hover:bg-primary/10"
      >
        <ChronicleIcon name="ChevronLeft" className="size-3.5" />
        返回项目文档
      </button>
    </div>
  );
}
