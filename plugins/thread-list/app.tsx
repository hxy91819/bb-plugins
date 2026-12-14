import {
  definePluginApp,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreferencesSync } from "./app/preferences/PreferencesSync.js";
import {
  MotionSettings,
  mountActivityMotion,
} from "./app/preferences/activity-motion.js";
import { ProjectList } from "./app/list/ProjectList.js";
import { SideChatsSync, SideChatsPanel } from "./app/model/side-chats.js";
import { moveThreadAction } from "./app/rows/moveThreadAction.js";

function ThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
}: PluginThreadListProps) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <TooltipProvider>
        <PreferencesSync />
        <SideChatsSync />
        <ProjectList
          activeThreadId={activeThreadId}
          onProjectSelect={onNavigate}
        />
      </TooltipProvider>
    </CompactViewportOverrideProvider>
  );
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "thread-activity-motion",
    mount: mountActivityMotion,
  });
  app.slots.settingsSection({
    id: "motion",
    title: "This device",
    component: MotionSettings,
  });
  app.slots.experimental_threadList({
    id: "thread-list",
    title: "Thread list",
    description:
      "Pinned threads, custom sections, projects, machines, and nested threads.",
    component: ThreadList,
  });
  app.slots.experimental_threadAction(moveThreadAction);
  app.slots.threadPanelAction({
    id: "side-chats",
    title: "Side chats",
    icon: "SideChat",
    component: SideChatsPanel,
    layout: "flush",
  });
});
