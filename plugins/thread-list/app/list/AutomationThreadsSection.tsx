import { useEffect, useId, useMemo, useState, type MouseEvent } from "react";
import {
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { SidebarProject } from "../model/use-sidebar-data.js";
import { SidebarWindowedItems } from "./SidebarWindowedItems.js";

const RUNTIME_LABELS: Record<PluginSidebarThread["runtimeStatus"], string> = {
  active: "Running",
  error: "Failed",
  idle: "Idle",
  pending: "Pending",
  provisioning: "Provisioning",
  starting: "Starting",
  stopping: "Stopping",
  "waiting-for-host": "Waiting for host",
};

function isUnread(thread: PluginSidebarThread): boolean {
  return !thread.isArchived && thread.isUnread;
}

export function AutomationThreadsSection({
  threads,
  projects,
  activeThreadId,
  onNavigate,
}: {
  threads: readonly PluginSidebarThread[];
  projects: readonly SidebarProject[];
  activeThreadId: string | null;
  onNavigate?: () => void;
}) {
  const navigate = useBbNavigate();
  const activeAutomationThread = threads.some(
    (thread) => thread.id === activeThreadId,
  )
    ? activeThreadId
    : null;
  const [expanded, setExpanded] = useState(activeAutomationThread !== null);
  useEffect(() => {
    if (activeAutomationThread !== null) setExpanded(true);
  }, [activeAutomationThread]);
  const sectionId = useId();
  const threadIds = useMemo(
    () => threads.map((thread) => thread.id),
    [threads],
  );
  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const unreadCount = threads.filter(isUnread).length;
  const openThread = (
    event: MouseEvent<HTMLAnchorElement>,
    threadId: string,
  ) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onNavigate?.();
    navigate.toThread(threadId);
  };

  return (
    <section className="px-2 py-1">
      <button
        type="button"
        aria-label={
          unreadCount > 0
            ? `Automation threads ${unreadCount} unread`
            : undefined
        }
        aria-expanded={expanded}
        aria-controls={sectionId}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-ui-sm text-sidebar-foreground hover:bg-sidebar-accent"
      >
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          className="size-4 shrink-0"
        />
        <span className="flex-1">Automation threads</span>
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="rounded-full bg-sidebar-accent px-2 text-ui-xs tabular-nums"
          >
            {unreadCount}
          </span>
        )}
      </button>
      <div id={sectionId} hidden={!expanded}>
        {expanded && threads.length === 0 && (
          <p className="px-2 py-1.5 ps-8 text-ui-sm text-muted-foreground">
            No automation threads
          </p>
        )}
        {expanded && threads.length > 0 && (
          <SidebarWindowedItems
            itemKeys={threadIds}
            estimateRows={() => 2}
            renderItem={(index) => {
              const thread = threads[index];
              if (thread === undefined) return null;
              const project =
                projectsById.get(thread.projectId) ?? "Unknown project";
              const runtime =
                RUNTIME_LABELS[thread.runtimeStatus] ??
                RUNTIME_LABELS[thread.status];
              const selected = thread.id === activeThreadId;
              return (
                <a
                  href={thread.href}
                  aria-current={selected ? "page" : undefined}
                  onClick={(event) => openThread(event, thread.id)}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 ps-8 text-ui-sm text-sidebar-foreground hover:bg-sidebar-accent",
                    selected && "bg-sidebar-accent",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate"
                      title={thread.displayTitle}
                    >
                      {thread.displayTitle}
                    </span>
                    <span
                      className="block truncate text-ui-xs text-muted-foreground"
                      title={project}
                    >
                      {project}
                    </span>
                  </span>
                  <span className="shrink-0 text-ui-xs text-muted-foreground">
                    {thread.isArchived ? `Archived · ${runtime}` : runtime}
                  </span>
                  {isUnread(thread) && (
                    <span className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground">
                      <span className="sr-only">Unread</span>
                    </span>
                  )}
                </a>
              );
            }}
          />
        )}
      </div>
    </section>
  );
}
