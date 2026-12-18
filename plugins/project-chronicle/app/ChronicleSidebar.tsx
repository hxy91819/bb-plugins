import { useMemo } from "react";
import {
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type PluginNavPanelProps,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import {
  CHRONICLE_PANEL_PATH,
  chronicleRpcContract,
} from "../shared/contract.js";
import { extractH2TitlesFromHtml } from "../shared/doc-html.js";
import {
  orderChronicleProjects,
  parseProjectIdFromSubPath,
} from "./ProjectChronicleView.js";
import { ChronicleIcon, cn } from "./ui.js";

export function ChronicleNavSidebar({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { projects, threads } = useSidebarThreads();
  const orderedProjects = useMemo(
    () => orderChronicleProjects(projects),
    [projects],
  );
  const requestedProjectId = parseProjectIdFromSubPath(subPath);
  const activeProjectId = requestedProjectId ?? orderedProjects[0]?.id ?? null;

  const docQuery = useRpcQuery({
    contract: chronicleRpcContract,
    method: "getProjectDocument",
    input: { projectId: activeProjectId ?? "" },
    enabled: activeProjectId !== null,
  });

  const runningByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of threads) {
      if (
        thread.status === "active" ||
        thread.status === "starting" ||
        thread.status === "pending"
      ) {
        counts.set(thread.projectId, (counts.get(thread.projectId) ?? 0) + 1);
      }
    }
    return counts;
  }, [threads]);

  const outlineTitles = useMemo(() => {
    const html = docQuery.data?.contentHtml ?? "";
    return extractH2TitlesFromHtml(html);
  }, [docQuery.data?.contentHtml]);

  const scrollToHeadingIndex = (index: number) => {
    const headings = document.querySelectorAll(
      '[data-testid="chronicle-rich-editor-surface"] h2',
    );
    const target = headings.item(index);
    if (
      target instanceof HTMLElement &&
      typeof target.scrollIntoView === "function"
    ) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto px-2.5 py-3 text-xs">
      <div className="space-y-1">
        <div className="px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground/80">
          项目文档
        </div>
        {orderedProjects.map((project) => {
          const active = activeProjectId === project.id;
          const running = runningByProject.get(project.id) ?? 0;
          return (
            <button
              key={project.id}
              type="button"
              onClick={() =>
                navigate.toPluginPanel(CHRONICLE_PANEL_PATH, {
                  subPath: project.id,
                })
              }
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                active
                  ? "bg-accent font-medium text-accent-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <ChronicleIcon
                  name="Folder"
                  className="size-3.5 shrink-0 opacity-75"
                />
                <span className="truncate">{project.name}</span>
              </span>
              {running > 0 ? (
                <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-xs font-medium text-primary">
                  {running}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {outlineTitles.length > 0 ? (
        <div className="space-y-1 border-t border-border/60 pt-3">
          <div className="px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground/80">
            文档大纲（H2 模块）
          </div>
          {outlineTitles.map((title, idx) => (
            <button
              key={`${idx}:${title}`}
              type="button"
              onClick={() => scrollToHeadingIndex(idx)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <span className="font-mono text-xs opacity-65">
                {String(idx + 1).padStart(2, "0")}
              </span>
              <span className="truncate">{title}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ChronicleProjectSidebar({ onNavigate }: PluginThreadListProps) {
  const navigate = useBbNavigate();
  const { projects, threads } = useSidebarThreads();
  const orderedProjects = useMemo(
    () => orderChronicleProjects(projects),
    [projects],
  );

  const statsByProject = useMemo(() => {
    const map = new Map<string, { total: number; running: number }>();
    for (const thread of threads) {
      const current = map.get(thread.projectId) ?? { total: 0, running: 0 };
      current.total += 1;
      if (
        thread.status === "active" ||
        thread.status === "starting" ||
        thread.status === "pending"
      ) {
        current.running += 1;
      }
      map.set(thread.projectId, current);
    }
    return map;
  }, [threads]);

  const openProjectDoc = (projectId: string) => {
    navigate.toPluginPanel(CHRONICLE_PANEL_PATH, { subPath: projectId });
    onNavigate?.();
  };

  return (
    <div className="space-y-1.5 px-2 py-2 text-xs">
      <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        点击项目直接打开活文档
      </div>
      {orderedProjects.map((project) => {
        const stats = statsByProject.get(project.id) ?? {
          total: 0,
          running: 0,
        };
        return (
          <button
            key={project.id}
            type="button"
            onClick={() => openProjectDoc(project.id)}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-border/70 hover:bg-muted/50"
          >
            <span className="flex min-w-0 items-center gap-2">
              <ChronicleIcon
                name="FileText"
                className="size-4 shrink-0 text-primary/80"
              />
              <span className="truncate font-medium text-foreground">
                {project.name}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              {stats.running > 0 ? (
                <span className="rounded-full bg-primary/15 px-1.5 py-0.5 font-medium text-primary">
                  {stats.running} 输出中
                </span>
              ) : null}
              <span>{stats.total} 会话</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
