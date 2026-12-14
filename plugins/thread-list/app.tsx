import {
  definePluginApp,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreferencesSync } from "./app/preferences/PreferencesSync.js";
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
    mount() {
      const style = document.createElement("style");
      const list = '[data-bb-plugin="thread-list-extras"]';
      const hidden =
        ':where([inert], [aria-hidden="true"], [data-state="collapsed"])';
      const icons = `${list} :is(.animate-spin, .motion-safe\\:animate-pulse, .bb-motion-spin, .bb-motion-pulse)`;
      const shine = `:is(${list}, [data-thread-window]) :is(.animate-shine, .animate-shine-icon, .bb-motion-shine)`;
      const staticShine = `
        -webkit-mask-image: none;
        mask-image: none;
        will-change: auto;
      `;
      style.textContent = `
        ${hidden} ${icons} { animation: none; }
        ${hidden} ${shine} { ${staticShine} }
        @media (pointer: coarse), (prefers-reduced-motion: reduce) {
          ${icons} { animation: none; }
          ${shine} { ${staticShine} }
        }
      `;
      document.head.appendChild(style);
      return () => style.remove();
    },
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
