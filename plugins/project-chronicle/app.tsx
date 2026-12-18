import type { ComponentType } from "react";
import {
  definePluginApp,
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalBadge,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { CHRONICLE_PANEL_PATH } from "./shared/contract.js";
import {
  ChronicleNavSidebar,
  ChronicleProjectSidebar,
} from "./app/ChronicleSidebar.js";
import {
  orderChronicleProjects,
  parseProjectIdFromSubPath,
  ProjectChronicleView,
} from "./app/ProjectChronicleView.js";
import {
  ThreadBacklinkBar,
  type ThreadBacklinkBarProps,
} from "./app/ThreadBacklinkBar.js";

function useChronicleRunningBadge(): ExperimentalBadge | null {
  const { threads } = useSidebarThreads();
  const runningCount = threads.reduce((count, thread) => {
    if (
      thread.status === "active" ||
      thread.status === "starting" ||
      thread.status === "pending"
    ) {
      return count + 1;
    }
    return count;
  }, 0);
  if (runningCount === 0) return null;
  return {
    count: runningCount,
    tone: "neutral",
    label: `${runningCount} active sessions`,
  };
}

function useChroniclePageTitle({
  subPath,
}: PluginNavPanelProps): ExperimentalPageTitle | null {
  const { projects } = useSidebarThreads();
  const requestedId = parseProjectIdFromSubPath(subPath);
  const ordered = orderChronicleProjects(projects);
  const effectiveId = requestedId ?? ordered[0]?.id ?? null;
  if (!effectiveId) return null;
  const project = ordered.find((candidate) => candidate.id === effectiveId);
  if (!project) return null;
  return {
    title: project.name,
    windowTitle: `项目文档 · ${project.name}`,
  };
}

interface OptionalThreadHeaderSlots {
  experimental_threadHeaderRow?: (registration: {
    id: string;
    component: ComponentType<ThreadBacklinkBarProps>;
  }) => void;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "chronicle",
    title: "项目文档",
    icon: "FileText",
    path: CHRONICLE_PANEL_PATH,
    component: ProjectChronicleView,
    experimental_sidebar: ChronicleNavSidebar,
    experimental_useBadge: useChronicleRunningBadge,
    experimental_usePageTitle: useChroniclePageTitle,
  });

  app.slots.experimental_threadList({
    id: "project-chronicle-sidebar",
    title: "项目文档视图",
    description:
      "用按时间与功能模块折叠的富文本活文档替代传统侧边会话列表，点击项目直接打开项目文档。",
    component: ChronicleProjectSidebar,
  });

  const optionalSlots = app.slots as unknown as OptionalThreadHeaderSlots;
  if (typeof optionalSlots.experimental_threadHeaderRow === "function") {
    optionalSlots.experimental_threadHeaderRow({
      id: "chronicle-backlink",
      component: ThreadBacklinkBar,
    });
  }

  app.commands.register({
    id: "open-project-chronicle",
    title: "Open Project Chronicle",
    run: (context) => {
      const navContext = context as unknown as {
        navigate?: { toPluginPanel?: (path: string) => void };
      };
      navContext.navigate?.toPluginPanel?.(CHRONICLE_PANEL_PATH);
    },
  });
});
