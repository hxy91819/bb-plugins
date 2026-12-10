import { useEffect, useMemo, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  buildSectionThreadList,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import { getCollapsedChildActivity } from "../model/thread-activity.js";
import { ThreadTreeNodeRow } from "./ProjectRow.js";
import { TopLevelSidebarSection } from "./TopLevelSidebarSection.js";

export function AutomationThreadsSection({
  threads,
  compareThreads,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
}: {
  threads: readonly PluginSidebarThread[];
  compareThreads: ThreadComparator;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}) {
  const containsSelected =
    selectedThreadId !== undefined &&
    threads.some((thread) => thread.id === selectedThreadId);
  const [collapsed, setCollapsed] = useState(!containsSelected);
  useEffect(() => {
    if (containsSelected) setCollapsed(false);
  }, [containsSelected, selectedThreadId]);
  const items = useMemo(
    () =>
      buildSectionThreadList(
        threads.map((thread) => ({ ...thread, sectionId: null })),
        compareThreads,
      ),
    [threads, compareThreads],
  );
  const activity = useMemo(() => getCollapsedChildActivity(threads), [threads]);
  if (threads.length === 0) return null;

  return (
    <TopLevelSidebarSection
      label="Automations"
      stickyHeader={false}
      collapsedActivity={activity}
      collapsedThreads={threads}
      collapseControl={{
        isCollapsed: collapsed,
        onToggleCollapsed: () => setCollapsed((value) => !value),
      }}
    >
      {items.map((item) =>
        item.kind === "thread" ? (
          <ThreadTreeNodeRow
            key={item.node.thread.id}
            projectId={item.node.thread.projectId}
            parentProjectId={null}
            node={item.node}
            depthOffset={0}
            isEnvGrouped={false}
            showProjectName
            selectedThreadId={selectedThreadId}
            collapsedThreadIds={collapsedThreadIds}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            onProjectSelect={onProjectSelect}
            onToggleThreadCollapsed={onToggleThreadCollapsed}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        ) : null,
      )}
    </TopLevelSidebarSection>
  );
}
