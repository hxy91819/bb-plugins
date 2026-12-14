// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import { DndContext, useDraggable } from "@dnd-kit/core";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { useSidebarReorderDnd } from "@/components/ui/use-sidebar-reorder-dnd";
import { SidebarTouchSensor } from "../dnd/sidebarTouchSensor.js";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarRenameProvider } from "./SidebarInlineRename.js";
import type {
  PluginSidebarProject,
  PluginSidebarSplitLayout,
  PluginSidebarThread,
  PluginSidebarThreadRowStatus,
  PluginProvidersState,
  PluginThreadActionEntry,
} from "@get-bb/plugin-sdk/app";
import {
  installTestPluginRuntime,
  renderSlot,
  type PluginSdkTestFakes,
  type RenderedSlot,
  type TestThreadActionsResolver,
} from "@get-bb/plugin-sdk/testing/app";
import {
  getCollapsedChildActivity,
  NO_COLLAPSED_CHILD_ACTIVITY,
} from "../model/thread-activity.js";
import {
  makeSidebarEnvironment,
  makeSidebarThread,
} from "../model/fixtures.js";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { sideChatsAtom } from "../model/side-chats.js";
import { SidebarProjectNamesContext } from "../model/use-sidebar-data.js";
import { sidebarShowProviderIconsAtom } from "../preferences/atoms.js";
import type { ThreadRowOptions } from "./ThreadRow.js";
import {
  preferenceValueAtom,
  resetPreferencesSyncForTest,
} from "../preferences/preferences-sync.js";
import {
  CustomizeRowActionsContext,
  ThreadRowActionsCustomizingContext,
} from "../list/customizeRowActionsContext.js";

installTestPluginRuntime();
const { SidebarDraftPresenceSync } =
  await import("../list/sidebarDraftPresence.js");
const { ThreadRowNavigationProvider } =
  await import("./threadRowNavigation.js");
const { resetSidebarTitleDoubleClickForTest, ThreadRow } =
  await import("./ThreadRow.js");

const DEFAULT_OPTIONS: ThreadRowOptions = {
  kind: "default",
  depth: 1,
  isCompact: false,
};

function createThread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return makeSidebarThread(overrides);
}

function activity(
  overrides: Partial<PluginSidebarThread["activity"]>,
): PluginSidebarThread["activity"] {
  return {
    workflows: 0,
    backgroundAgents: 0,
    backgroundCommands: 0,
    planMode: 0,
    goals: 0,
    ...overrides,
  };
}

interface HarnessProps {
  thread: PluginSidebarThread;
  projects?: PluginSidebarProject[];
  isCompactViewport?: boolean;
  crossProjectId?: string | null;
  parentProjectId?: string | null;
  showProjectName?: boolean;
  isActive?: boolean;
  options?: ThreadRowOptions;
  onRowEvent?: () => void;
  onCustomizeRowActions?: (threadId: string) => void;
  onFinishCustomizingRowActions?: (restoreFocus: boolean) => void;
}

function ThreadRowHarness({
  thread,
  projects = [],
  isCompactViewport,
  crossProjectId = null,
  parentProjectId = null,
  showProjectName = false,
  isActive = false,
  options = DEFAULT_OPTIONS,
  onRowEvent,
  onCustomizeRowActions,
  onFinishCustomizingRowActions,
}: HarnessProps) {
  const row = (
    <ThreadRow
      thread={thread}
      crossProjectId={crossProjectId}
      parentProjectId={parentProjectId}
      showProjectName={showProjectName}
      isActive={isActive}
      options={options}
    />
  );
  const content = (
    <TooltipProvider>
      <SidebarDraftPresenceSync />
      <ThreadRowNavigationProvider>
        <SidebarRenameProvider>
          <CustomizeRowActionsContext.Provider
            value={onCustomizeRowActions ?? null}
          >
            <ThreadRowActionsCustomizingContext.Provider
              value={
                onFinishCustomizingRowActions
                  ? {
                      threadId: thread.id,
                      onDone: onFinishCustomizingRowActions,
                    }
                  : null
              }
            >
              <div
                onPointerDown={onRowEvent}
                onKeyDown={onRowEvent}
                onClick={onRowEvent}
              >
                <SidebarProjectNamesContext.Provider
                  value={
                    new Map(
                      projects.map((project) => [project.id, project.name]),
                    )
                  }
                >
                  {row}
                </SidebarProjectNamesContext.Provider>
              </div>
            </ThreadRowActionsCustomizingContext.Provider>
          </CustomizeRowActionsContext.Provider>
        </SidebarRenameProvider>
      </ThreadRowNavigationProvider>
    </TooltipProvider>
  );
  return isCompactViewport === undefined ? (
    content
  ) : (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      {content}
    </CompactViewportOverrideProvider>
  );
}

interface RenderThreadRowArgs extends Omit<HarnessProps, "thread"> {
  thread?: PluginSidebarThread;
  hasComposerDraft?: boolean;
  hiddenDraftThreadIds?: string[];
  shortcutKey?: string;
  pluginStatus?: PluginSidebarThreadRowStatus;
  splitLayout?: PluginSidebarSplitLayout;
  providers?: PluginProvidersState["providers"];
  sdk?: PluginSdkTestFakes;
  threadActions?: TestThreadActionsResolver;
}

function renderThreadRow({
  thread = createThread(),
  hasComposerDraft = false,
  hiddenDraftThreadIds = [],
  shortcutKey,
  pluginStatus,
  splitLayout,
  projects = [],
  providers = [],
  sdk,
  threadActions = hostThreadActions(),
  ...harness
}: RenderThreadRowArgs = {}): RenderedSlot & {
  rerenderThreadRow(nextThread: PluginSidebarThread): void;
} {
  const slot = renderSlot(
    { component: ThreadRowHarness },
    { thread, projects, ...harness },
    {
      sidebarThreads: { threads: [thread], projects },
      providers: { providers },
      sidebarDraftThreadIds: [
        ...(hasComposerDraft ? [thread.id] : []),
        ...hiddenDraftThreadIds,
      ],
      sidebarRowStatuses: pluginStatus ? { [thread.id]: pluginStatus } : {},
      sidebarShortcuts: shortcutKey
        ? {
            [thread.id]: {
              label: `⌘${shortcutKey}`,
              ariaKeyshortcuts: `Meta+${shortcutKey}`,
            },
          }
        : {},
      sidebarSplitLayout: splitLayout,
      sdk,
      threadActions,
    },
  );
  return Object.assign(slot, {
    rerenderThreadRow(nextThread: PluginSidebarThread) {
      slot.lifecycle.rerender(
        <ThreadRowHarness
          thread={nextThread}
          projects={projects}
          {...harness}
        />,
      );
    },
  });
}

function twoPaneLayout(threadId: string): PluginSidebarSplitLayout {
  return {
    panes: [
      {
        paneId: "pane-thread",
        rect: { x: 0, y: 0, width: 0.5, height: 1 },
        threadId,
        isFocused: true,
      },
      {
        paneId: "pane-compose",
        rect: { x: 0.5, y: 0, width: 0.5, height: 1 },
        threadId: null,
        isFocused: false,
      },
    ],
  };
}

function renderSplitThreadRow(args: RenderThreadRowArgs = {}) {
  const thread = args.thread ?? createThread();
  return renderThreadRow({
    ...args,
    thread,
    splitLayout: twoPaneLayout(thread.id),
  });
}

function renderedIndicators(): Array<string | null> {
  return Array.from(
    document.querySelectorAll("[data-thread-status-glyph]"),
    (glyph) => glyph.getAttribute("data-thread-status-glyph"),
  );
}

function statusGlyph(): HTMLElement {
  const glyph = document.querySelector<HTMLElement>(
    "[data-thread-status-glyph]",
  );
  if (!glyph) {
    throw new Error("Expected a thread status glyph");
  }
  return glyph;
}

function openActionsMenu() {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Thread actions" }),
    {
      button: 0,
    },
  );
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface RanThreadAction {
  key: string;
  threadId: string;
}

function hostThreadActions({
  ran = [],
  archiveRun,
}: {
  ran?: RanThreadAction[];
  archiveRun?: () => Promise<void>;
} = {}): TestThreadActionsResolver {
  return (thread, { requestRename }) => {
    const entry = (
      key: string,
      label: string,
      icon: string,
      run: () => Promise<void> = async () => {
        ran.push({ key, threadId: thread.id });
      },
    ): PluginThreadActionEntry => ({
      key,
      pluginId: key.split("/")[0] ?? "bb--core",
      group: "2_organize",
      action: {
        label,
        icon,
        run: () => run().catch(() => undefined),
      },
    });
    const isArchived = thread.archivedAt !== null;
    return [
      entry("bb--core/copyLink", "Copy thread link", "Copy"),
      entry(
        "bb--core/pin",
        thread.pinnedAt === null ? "Pin" : "Unpin",
        thread.pinnedAt === null ? "Pin" : "PinOff",
      ),
      ...(thread.parentThreadId === null && !isArchived
        ? [entry("thread-list-extras/move", "Move to section", "SectionMove")]
        : []),
      entry("bb--core/rename", "Rename", "Edit", async () => {
        requestRename(thread.id);
      }),
      entry(
        "bb--core/archive",
        isArchived ? "Unarchive" : "Archive",
        isArchived ? "ArchiveRestore" : "Archive",
        archiveRun,
      ),
    ];
  };
}

afterEach(() => {
  cleanup();
  getDefaultStore().set(sideChatsAtom, []);
  vi.restoreAllMocks();
  resetSidebarTitleDoubleClickForTest();
  resetPreferencesSyncForTest();
});

describe("ThreadRow", () => {
  it.each([
    {
      parentThreadId: null,
      collapsed: false,
      sourceId: "thr_test",
      working: false,
      unread: true,
    },
    {
      parentThreadId: "parent",
      collapsed: false,
      sourceId: "thr_test",
      working: false,
      unread: true,
    },
    {
      parentThreadId: "parent",
      collapsed: false,
      sourceId: "thr_test",
      working: true,
      unread: true,
    },
    {
      parentThreadId: null,
      collapsed: true,
      sourceId: "child",
      working: false,
      unread: true,
    },
    {
      parentThreadId: null,
      collapsed: true,
      sourceId: "child",
      working: true,
      unread: true,
    },
    {
      parentThreadId: null,
      collapsed: false,
      sourceId: "child",
      working: false,
      unread: false,
    },
    {
      parentThreadId: null,
      collapsed: true,
      sourceId: "other",
      working: false,
      unread: false,
    },
  ])(
    "shows side-chat unread only on its owner or collapsed ancestor ($parentThreadId, $collapsed, $sourceId, $working)",
    ({ parentThreadId, collapsed, sourceId, working, unread }) => {
      getDefaultStore().set(sideChatsAtom, [
        makeThreadResponse({
          id: "side",
          sourceThreadId: sourceId,
          lastReadAt: 100,
          latestAttentionAt: 200,
        }),
      ]);
      const thread = createThread({
        parentThreadId,
        isUnread: false,
        status: working ? "active" : "idle",
        runtimeStatus: working ? "active" : "idle",
      });
      const row = renderThreadRow({
        thread,
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed: collapsed,
          childCount: 1,
          childActivity: {
            ...NO_COLLAPSED_CHILD_ACTIVITY,
            threadIds: ["child"],
          },
          onToggleCollapsed: vi.fn(),
        },
      });
      expect(
        Boolean(
          screen.queryByRole("img", {
            name: /Thread working with unread replies$/,
          }),
        ),
      ).toBe(unread && working);
      if (!working)
        expect(renderedIndicators()).toEqual(unread ? ["unread-success"] : []);
      row.rerenderThreadRow({ ...thread, isUnread: false, lastReadAt: 300 });
      if (!working)
        expect(renderedIndicators()).toEqual(unread ? ["unread-success"] : []);
      act(() => getDefaultStore().set(sideChatsAtom, []));
      expect(
        screen.queryByRole("img", {
          name: /Thread working with unread replies$/,
        }),
      ).toBeNull();
      expect(renderedIndicators()).toEqual(working ? ["runtime"] : []);
      expect(row.inspection.sdkCalls).toEqual([]);
    },
  );

  it("shows the registered provider icon by default and keeps it visible during inline rename", async () => {
    const provider: PluginProvidersState["providers"][number] = {
      id: "provider-test",
      pluginId: "provider-test",
      displayName: "Test Provider",
      logoUrl: "/provider-test.svg",
      available: true,
      maintenance: { health: false, usage: false, installation: false },
      capabilities: {
        supportsThreadArchive: true,
        supportsThreadRename: true,
        supportsServiceTier: false,
        supportsNativeUserQuestion: false,
        supportsFork: true,
        supportsSessionRewind: false,
        modelCatalogScope: "workspace",
        permissionModes: ["accept-edits", "auto", "full"],
      },
      composerActions: [],
      completedTurnDisplay: "collapse",
    };
    const slot = renderThreadRow({ providers: [provider] });
    expect(screen.getByRole("img", { name: "Test Provider" })).toBeTruthy();
    expect(
      slot.container.querySelector('[data-provider-logo="/provider-test.svg"]'),
    ).toBeTruthy();

    fireEvent.doubleClick(screen.getByText("Thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(screen.getByRole("img", { name: "Test Provider" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "Scratch name" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    expect(screen.getByRole("img", { name: "Test Provider" })).toBeTruthy();
    expect(slot.inspection.navigateCalls).toEqual([]);

    slot.rerenderThreadRow(createThread({ providerId: "missing" }));
    expect(screen.queryByRole("img", { name: "Test Provider" })).toBeNull();
    expect(
      slot.container.querySelector("[data-sidebar-thread-provider]"),
    ).toBeNull();

    slot.rerenderThreadRow(createThread());
    act(() => getDefaultStore().set(sidebarShowProviderIconsAtom, false));
    expect(
      slot.container.querySelector("[data-sidebar-thread-provider]"),
    ).toBeNull();
  });

  it("links the row to the thread href and leaves a plain click to the host", () => {
    const slot = renderThreadRow({
      thread: createThread({ href: "/projects/proj_test/threads/thr_test" }),
    });
    const link = screen.getByRole("link", { name: "Open Thread" });
    expect(link.getAttribute("href")).toBe(
      "/projects/proj_test/threads/thr_test",
    );
    expect(link.getAttribute("data-sidebar-thread-shortcut-target")).toBe("");
    expect(link.getAttribute("data-sidebar-thread-id")).toBe("thr_test");
    expect(link.getAttribute("data-sidebar-rename-anchor")).toBe("");
    expect(link.closest("[data-sidebar-rename-row]")).not.toBeNull();
    fireEvent.click(link);
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it.each([
    ["meta", { metaKey: true }],
    ["ctrl", { ctrlKey: true }],
  ])("opens the thread in a split on %s-click", (_label, modifier) => {
    const slot = renderThreadRow();
    const link = screen.getByRole("link", { name: "Open Thread" });
    const event = fireEvent.click(link, modifier);
    expect(event).toBe(false);
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_test", options: { split: true } },
    ]);
  });

  it("keeps desktop restore available, hides it on mobile, and blocks row event propagation", async () => {
    const thread = createThread({ archivedAt: 1, isArchived: true });
    const rowEvent = vi.fn();
    const ran: RanThreadAction[] = [];
    renderThreadRow({
      thread,
      onRowEvent: rowEvent,
      threadActions: hostThreadActions({ ran }),
    });
    const restore = screen.getByRole("button", { name: "Unarchive" });
    expect(restore.querySelector('[data-icon="ArchiveRestore"]')).toBeTruthy();
    expect(restore.closest("[data-sidebar-hover-actions-open]")).toBeNull();
    expect(
      restore.closest(".\\[\\@media\\(hover\\:none\\)\\]\\:hidden"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    fireEvent.pointerDown(restore, { pointerType: "touch", button: 0 });
    fireEvent.keyDown(restore, { key: "Enter" });
    fireEvent.click(restore);
    await waitFor(() =>
      expect(ran).toEqual([{ key: "bb--core/archive", threadId: "thr_test" }]),
    );
    expect(rowEvent).not.toHaveBeenCalled();
  });

  it("disables a row action button while its run is in flight and recovers when it fails", async () => {
    const pending = deferred();
    const archiveRun = vi.fn(() => pending.promise);
    renderThreadRow({
      thread: createThread({ archivedAt: 1, isArchived: true }),
      threadActions: hostThreadActions({ archiveRun }),
    });
    const restore = screen.getByRole<HTMLButtonElement>("button", {
      name: "Unarchive",
    });
    expect(restore.disabled).toBe(false);
    fireEvent.click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    fireEvent.click(restore);
    expect(archiveRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error("Unarchive failed"));
      await pending.promise.catch(() => undefined);
    });
    await waitFor(() => expect(restore.disabled).toBe(false));
  });

  it("shows the configured row actions in order and reserves their width", async () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "bb--core/pin",
      "bb--core/copyLink",
      "bb--core/archive",
    ]);
    const ran: RanThreadAction[] = [];
    renderThreadRow({ threadActions: hostThreadActions({ ran }) });
    const controls = document.querySelector("[data-sidebar-row-controls]");
    expect(
      Array.from(controls?.querySelectorAll("button") ?? []).map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Pin", "Copy thread link", "Archive", "Thread actions"]);
    expect(
      document
        .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
        ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
    ).toBe("calc(var(--spacing) * 22.5)");
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() =>
      expect(ran).toEqual([{ key: "bb--core/pin", threadId: "thr_test" }]),
    );
  });

  it("skips row action keys that have no action for the thread", () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "thread-list-extras/move",
      "plugin-gone/action",
      "bb--core/archive",
    ]);
    renderThreadRow({
      thread: createThread({ parentThreadId: "thr_parent" }),
    });
    expect(
      screen.queryByRole("button", { name: "Move to section" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    expect(
      document
        .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
        ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
    ).toBe("calc(var(--spacing) * 7.5)");
  });

  it("shows only the actions menu when every row action is turned off", () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), []);
    renderThreadRow();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("button", { name: "Thread actions" })).toBeTruthy();
    expect(
      document
        .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
        ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
    ).toBe("calc(var(--spacing) * 0)");
  });

  it.each([
    [[]],
    [["bb--core/pin", "bb--core/copyLink", "bb--core/archive"]],
  ] as const)(
    "reserves one action for an archived row whatever the row actions (%j)",
    (rowActions) => {
      getDefaultStore().set(preferenceValueAtom("rowActions"), [...rowActions]);
      renderThreadRow({
        thread: createThread({ archivedAt: 1, isArchived: true }),
      });
      expect(
        document
          .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
          ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
      ).toBe("calc(var(--spacing) * 7.5)");
    },
  );

  it("starts the inline rename directly from a Rename row action", async () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "bb--core/rename",
    ]);
    renderThreadRow();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Thread");
  });

  it.each(["dropdown", "context"] as const)(
    "adds Customize row actions to the %s menu",
    async (surface) => {
      const customize = vi.fn();
      renderThreadRow({ onCustomizeRowActions: customize });
      if (surface === "dropdown") {
        fireEvent.click(screen.getByRole("button", { name: "Thread actions" }));
      } else {
        fireEvent.contextMenu(
          screen.getByRole("link", { name: "Open Thread" }),
        );
      }
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Customize row actions" }),
      );
      expect(customize).toHaveBeenCalledWith("thr_test");
    },
  );

  it("leaves Customize row actions out when the list cannot customize", async () => {
    renderThreadRow();
    fireEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(
      screen.queryByRole("menuitem", { name: "Customize row actions" }),
    ).toBeNull();
  });

  it("customizes row actions on the real row until Done", () => {
    const finish = vi.fn();
    renderThreadRow({ onFinishCustomizingRowActions: finish });
    expect(screen.getByRole("link", { name: "Open Thread" })).toBeTruthy();
    expect(
      document
        .querySelector("[data-sidebar-thread-trailing]")
        ?.classList.contains("hidden"),
    ).toBe(true);
    expect(screen.getByRole("group", { name: "Row actions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(finish).toHaveBeenCalledWith(true);
  });

  it.each(["dropdown", "context"] as const)(
    "starts an inline rename once the %s menu has closed",
    async (surface) => {
      renderThreadRow();
      if (surface === "dropdown") {
        fireEvent.click(screen.getByRole("button", { name: "Thread actions" }));
      } else {
        fireEvent.contextMenu(
          screen.getByRole("link", { name: "Open Thread" }),
        );
      }
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
      const input = await screen.findByRole("textbox", { name: "Thread name" });
      expect(input).toHaveProperty("value", "Thread");
    },
  );

  it("suppresses the context menu while the title is being edited", async () => {
    renderThreadRow();
    fireEvent.doubleClick(screen.getByText("Thread"));
    await screen.findByRole("textbox", { name: "Thread name" });
    expect(
      screen
        .getByTestId("bb-thread-actions-context-menu")
        .getAttribute("data-disabled"),
    ).toBe("true");
  });

  const splitWorkingCases: Array<{
    label: string;
    pluginStatus?: PluginSidebarThreadRowStatus;
    thread: PluginSidebarThread;
  }> = [
    {
      label: "runtime + pending input",
      thread: createThread({
        status: "active",
        runtimeStatus: "active",
        hasPendingInteraction: true,
      }),
    },
    {
      label: "workflow + pending input",
      thread: createThread({
        hasPendingInteraction: true,
        activity: activity({ workflows: 1 }),
      }),
    },
    {
      label: "background agent + unread error",
      thread: createThread({
        status: "error",
        activity: activity({ backgroundAgents: 1 }),
      }),
    },
    {
      label: "background command + pending input",
      thread: createThread({
        hasPendingInteraction: true,
        activity: activity({ backgroundCommands: 1 }),
      }),
    },
    {
      label: "plan mode + unread error",
      thread: createThread({
        status: "error",
        activity: activity({ planMode: 1 }),
      }),
    },
    {
      label: "goal + pending input",
      thread: createThread({
        hasPendingInteraction: true,
        activity: activity({ goals: 1 }),
      }),
    },
    {
      label: "plugin running + unread error",
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin running",
        tone: "running",
      },
      thread: createThread({ status: "error" }),
    },
  ];

  it.each(splitWorkingCases)(
    "shimmers the split map for $label",
    ({ pluginStatus, thread }) => {
      const { container } = renderSplitThreadRow({ pluginStatus, thread });

      const splitMap = screen.getByRole("img", { name: /open in split/ });
      expect(Array.from(splitMap.classList)).toContain("animate-shine-icon");
      expect(
        splitMap.closest("[data-sidebar-thread-trailing-indicator]"),
      ).not.toBeNull();
      expect(container.querySelector("[data-thread-status-glyph]")).toBeNull();
    },
  );

  it.each([
    ["idle", createThread({ lastReadAt: 1, latestAttentionAt: 1 })],
    ["unread error only", createThread({ status: "error" })],
  ])("keeps the split map static for %s", (_label, thread) => {
    renderSplitThreadRow({ thread });

    const splitMap = screen.getByRole("img", { name: /open in split/ });
    expect(Array.from(splitMap.classList)).not.toContain("animate-shine-icon");
  });

  it("marks the row as open in a split and omits the map when the thread is in no pane", () => {
    const { container, unmount } = renderSplitThreadRow();
    expect(
      container.querySelector(".bb-sidebar-open-in-split-row"),
    ).not.toBeNull();
    unmount();

    const other = renderThreadRow({ splitLayout: twoPaneLayout("thr_other") });
    expect(screen.queryByRole("img", { name: /open in split/ })).toBeNull();
    expect(
      other.container.querySelector(".bb-sidebar-open-in-split-row"),
    ).toBeNull();
  });

  it.each([
    {
      label: "pending input",
      expectedStatus: "Thread needs user input",
      thread: createThread({ hasPendingInteraction: true }),
    },
    {
      label: "unread error",
      expectedStatus: "Unread thread failed",
      thread: createThread({ status: "error" }),
    },
    {
      label: "plugin status",
      expectedStatus: "Plugin improving draft",
      pluginStatus: {
        icon: "AiContentGenerator01" as const,
        label: "Plugin improving draft",
      },
      thread: createThread(),
    },
  ])(
    "preserves the $label status in the split map accessible name",
    ({ expectedStatus, pluginStatus, thread }) => {
      renderSplitThreadRow({ pluginStatus, thread });

      expect(
        screen
          .getByRole("img", { name: /open in split/ })
          .getAttribute("aria-label"),
      ).toBe(`Thread — open in split; ${expectedStatus}`);
    },
  );

  it("puts the draft glyph in the trailing status slot", () => {
    renderThreadRow({
      hasComposerDraft: true,
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
    });

    const draftGlyph = statusGlyph();
    expect(draftGlyph.getAttribute("data-thread-status-glyph")).toBe("draft");
    expect(draftGlyph.hasAttribute("data-hide-idle-draft-label")).toBe(true);
    expect(
      draftGlyph.closest("[data-sidebar-thread-trailing-indicator]"),
    ).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Open Thread (unsubmitted draft)" }),
    ).not.toBeNull();
  });

  it("passes a plugin status over the draft glyph and drops it without one", () => {
    const withStatus = renderThreadRow({
      hasComposerDraft: true,
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin improving draft",
      },
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
    });

    expect(statusGlyph().getAttribute("data-thread-status-glyph")).toBe(
      "draft",
    );
    expect(statusGlyph().getAttribute("data-row-status")).toBe(
      "Plugin improving draft",
    );
    withStatus.unmount();

    renderThreadRow({
      hasComposerDraft: true,
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
    });
    expect(statusGlyph().getAttribute("data-thread-status-glyph")).toBe(
      "draft",
    );
    expect(statusGlyph().hasAttribute("data-row-status")).toBe(false);
  });

  it("shows a keyboard shortcut in place of a plugin status", () => {
    renderThreadRow({
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin improving draft",
      },
      shortcutKey: "3",
    });

    expect(screen.getByText("⌘3")).not.toBeNull();
    expect(renderedIndicators()).toEqual([]);
  });

  it("shows a keyboard shortcut in place of a split mini-map", () => {
    renderSplitThreadRow({ shortcutKey: "3" });

    expect(screen.getByText("⌘3")).not.toBeNull();
    expect(screen.queryByRole("img", { name: /open in split/ })).toBeNull();
  });

  it("passes the plugin status tone through to the status glyph", () => {
    renderThreadRow({
      hasComposerDraft: true,
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin improving draft",
        tone: "success",
      },
    });

    expect(statusGlyph().getAttribute("data-row-status")).toBe(
      "Plugin improving draft",
    );
    expect(statusGlyph().getAttribute("data-row-status-tone")).toBe("success");
  });

  it("keeps the runtime indicator ahead of a plugin status", () => {
    renderThreadRow({
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin improving draft",
      },
      thread: createThread({
        status: "active",
        runtimeStatus: "active",
        isUnread: false,
      }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
    expect(
      statusGlyph().closest("[data-sidebar-thread-trailing-indicator]"),
    ).not.toBeNull();
  });

  it.each([true, false] as const)(
    "keeps the working-draft indicator ahead of the runtime indicator when isActive=%s",
    (isActive) => {
      renderThreadRow({
        hasComposerDraft: true,
        isActive,
        thread: createThread({ status: "active", runtimeStatus: "active" }),
      });

      expect(renderedIndicators()).toEqual(["working-draft"]);
    },
  );

  it("renders the host title component and labels the row with the resolved display title", () => {
    const { container } = renderThreadRow({
      thread: createThread({
        title: "Compare @thread:thr_mentioned in @project:proj_mentioned",
        titleFallback:
          "Compare @thread:thr_mentioned in @project:proj_mentioned",
        displayTitle: "Compare Mention target in Mention project",
      }),
    });

    expect(
      container.querySelector('[data-thread-title="thr_test"]')?.textContent,
    ).toBe("Compare Mention target in Mention project");
    expect(
      screen.getByRole("link", {
        name: "Open Compare Mention target in Mention project",
      }),
    ).not.toBeNull();
    expect(
      screen.getByTitle("Compare Mention target in Mention project"),
    ).not.toBeNull();
    expect(screen.queryByText(/@thread:thr_mentioned/)).toBeNull();
  });

  it("marks a child from another project with the project name", () => {
    const { container } = renderThreadRow({
      crossProjectId: "proj_other",
      projects: [
        {
          id: "proj_other",
          name: "Web App",
          isPersonal: false,
          href: "/projects/proj_other",
          settingsHref: "/projects/proj_other/settings",
        },
      ],
      thread: createThread({
        parentThreadId: "thr_parent",
        projectId: "proj_other",
      }),
    });

    const marker = container.querySelector(
      "[data-sidebar-thread-cross-project]",
    );
    expect(marker?.getAttribute("aria-label")).toBe("In project Web App");
    expect(marker?.querySelector('[data-icon="FolderExport"]')).not.toBeNull();
    expect(
      marker?.parentElement?.previousElementSibling?.querySelector(
        ".bb-thread-title",
      ),
    ).not.toBeNull();
    expect(
      marker?.closest("[data-sidebar-thread-trailing-indicator]"),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open Thread" }).getAttribute("href"),
    ).toBe("/projects/proj_other/threads/thr_test");
  });

  it("shows its project in chronological mode", () => {
    const project = {
      id: "proj_work",
      name: "Web App",
      isPersonal: false,
      href: "/projects/proj_work",
      settingsHref: "/projects/proj_work/settings",
    };
    const { container } = renderThreadRow({
      thread: createThread({ projectId: project.id }),
      projects: [project],
      showProjectName: true,
    });

    expect(
      container.querySelector("[data-sidebar-thread-project-name]")
        ?.textContent,
    ).toBe("Web App");
    expect(
      screen.getByRole("link", { name: "Open Thread in Web App" }),
    ).not.toBeNull();
  });

  it("omits the project label for a child thread in the same project as its parent", () => {
    const project = {
      id: "proj_work",
      name: "Web App",
      isPersonal: false,
      href: "/projects/proj_work",
      settingsHref: "/projects/proj_work/settings",
    };
    const { container } = renderThreadRow({
      thread: createThread({
        id: "thr_child",
        parentThreadId: "thr_parent",
        projectId: project.id,
      }),
      parentProjectId: project.id,
      options: {
        ...DEFAULT_OPTIONS,
        depth: 1,
      },
      projects: [project],
      showProjectName: true,
    });

    expect(
      container.querySelector("[data-sidebar-thread-project-name]"),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "Open Thread" })).not.toBeNull();
  });

  it("shows the project label for a child thread in a different project from its parent", () => {
    const parentProject = {
      id: "proj_parent",
      name: "Parent App",
      isPersonal: false,
      href: "/projects/proj_parent",
      settingsHref: "/projects/proj_parent/settings",
    };
    const childProject = {
      id: "proj_child",
      name: "Child App",
      isPersonal: false,
      href: "/projects/proj_child",
      settingsHref: "/projects/proj_child/settings",
    };
    const { container } = renderThreadRow({
      thread: createThread({
        id: "thr_child",
        parentThreadId: "thr_parent",
        projectId: childProject.id,
      }),
      parentProjectId: parentProject.id,
      options: {
        ...DEFAULT_OPTIONS,
        depth: 1,
      },
      projects: [parentProject, childProject],
      showProjectName: true,
    });

    expect(
      container.querySelector("[data-sidebar-thread-project-name]")
        ?.textContent,
    ).toBe("Child App");
  });

  it("shows the project label for top-level rows", () => {
    const project = {
      id: "proj_work",
      name: "Web App",
      isPersonal: false,
      href: "/projects/proj_work",
      settingsHref: "/projects/proj_work/settings",
    };
    const { container } = renderThreadRow({
      thread: createThread({ projectId: project.id }),
      parentProjectId: null,
      options: {
        ...DEFAULT_OPTIONS,
        depth: 0,
      },
      projects: [project],
      showProjectName: true,
    });

    expect(
      container.querySelector("[data-sidebar-thread-project-name]")
        ?.textContent,
    ).toBe("Web App");
  });

  it.each([true, false])(
    "renders a visible project name when compact viewport is %s",
    (isCompactViewport) => {
      const project = {
        id: "proj_work",
        name: "Web App",
        isPersonal: false,
        href: "/projects/proj_work",
        settingsHref: "/projects/proj_work/settings",
      };
      const { container } = renderThreadRow({
        thread: createThread({ projectId: project.id }),
        projects: [project],
        showProjectName: true,
        isCompactViewport,
      });

      const projectBadge = container.querySelector(
        "[data-sidebar-thread-project-name]",
      );
      expect(projectBadge?.textContent).toBe("Web App");
      expect(
        screen.getByRole("link", { name: "Open Thread in Web App" }),
      ).toBeTruthy();
    },
  );

  it("falls back to a generic label when the other project is unknown", () => {
    const { container } = renderThreadRow({
      crossProjectId: "proj_unknown",
      thread: createThread({
        parentThreadId: "thr_parent",
        projectId: "proj_unknown",
      }),
    });

    expect(
      container
        .querySelector("[data-sidebar-thread-cross-project]")
        ?.getAttribute("aria-label"),
    ).toBe("In another project");
  });

  it("opens the thread when the cross-project marker is clicked", () => {
    const { container } = renderThreadRow({
      crossProjectId: "proj_other",
      thread: createThread({
        parentThreadId: "thr_parent",
        projectId: "proj_other",
      }),
    });
    const link = screen.getByRole("link", { name: "Open Thread" });
    const onLinkClick = vi.fn();
    link.addEventListener("click", onLinkClick);

    fireEvent.click(
      container.querySelector("[data-sidebar-thread-cross-project]")!,
    );

    expect(onLinkClick).toHaveBeenCalledTimes(1);
  });

  it("omits the cross-project marker for same-project rows", () => {
    const { container } = renderThreadRow({});
    expect(
      container.querySelector("[data-sidebar-thread-cross-project]"),
    ).toBeNull();
  });

  it("shows the needs-input indicator when the thread needs user input", () => {
    renderThreadRow({
      thread: createThread({ hasPendingInteraction: true }),
    });

    expect(renderedIndicators()).toEqual(["waiting-for-input"]);
  });

  it("clocks a thread with queued work, and drops the clock once it runs", () => {
    const { rerenderThreadRow } = renderThreadRow({
      thread: createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "waiting",
      }),
    });

    expect(renderedIndicators()).toEqual(["queued-waiting"]);

    rerenderThreadRow(
      createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "waiting",
        runtimeStatus: "active",
      }),
    );
    expect(renderedIndicators()).toEqual(["runtime"]);
  });

  it("shows unread success instead of queued work", () => {
    renderThreadRow({
      thread: createThread({
        status: "idle",
        lastReadAt: 1_000,
        latestAttentionAt: 2_000,
        queuedWork: "waiting",
      }),
    });

    expect(renderedIndicators()).toEqual(["unread-success"]);
  });

  it("tells a failed queued row apart from a failed thread", () => {
    renderThreadRow({
      thread: createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "failed",
      }),
    });
    expect(renderedIndicators()).toEqual(["queued-failed"]);

    cleanup();
    renderThreadRow({
      thread: createThread({
        status: "error",
        lastReadAt: 0,
        latestAttentionAt: 10,
      }),
    });
    expect(renderedIndicators()).toEqual(["unread-error"]);
  });

  it.each([true, false])(
    "reserves a stable action slot beside a parent disclosure (collapsed: %s)",
    (isCollapsed) => {
      const onToggleCollapsed = vi.fn();
      renderThreadRow({
        thread: createThread({
          title: "Nested discussion with enough text to fill the sidebar width",
          displayTitle:
            "Nested discussion with enough text to fill the sidebar width",
        }),
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed,
          childCount: 1,
          childActivity: NO_COLLAPSED_CHILD_ACTIVITY,
          onToggleCollapsed,
        },
      });
      const toggle = screen.getByRole("button", {
        name: /(?:Expand|Collapse) Nested discussion/,
      });
      const titleContainer = toggle.parentElement;
      const link = screen.getByRole("link", {
        name: "Open Nested discussion with enough text to fill the sidebar width",
      });
      const navigationTarget = link.parentElement;
      const titleWrapper = link.nextElementSibling;
      expect(
        titleContainer?.classList.contains("bb-sidebar-hover-actions-inset"),
      ).toBe(false);
      expect(
        titleContainer?.classList.contains(
          "pr-(--bb-sidebar-hover-actions-inset)",
        ),
      ).toBe(false);
      expect(
        titleContainer?.style.getPropertyValue(
          "--bb-sidebar-hover-actions-inset",
        ),
      ).toBe("calc(var(--spacing) * 0)");
      expect(
        titleContainer?.classList.contains("[@media(hover:none)]:pr-0"),
      ).toBe(false);
      expect(navigationTarget?.classList.contains("flex-1")).toBe(true);
      expect(titleWrapper?.classList.contains("flex-1")).toBe(false);
      expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
      fireEvent.click(toggle);
      expect(onToggleCollapsed).toHaveBeenCalledWith("thr_test");
    },
  );

  it("keeps other quick actions on parents and archive on ordinary rows", () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "bb--core/pin",
      "bb--core/copyLink",
      "bb--core/archive",
    ]);
    renderThreadRow({
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: true,
        childCount: 1,
        childActivity: NO_COLLAPSED_CHILD_ACTIVITY,
        onToggleCollapsed: vi.fn(),
      },
    });
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pin" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy thread link" }),
    ).toBeTruthy();
    cleanup();
    renderThreadRow();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
  });

  it("routes a tap on the bare row through its navigation link", () => {
    renderThreadRow();
    const link = screen.getByRole("link", { name: "Open Thread" });
    const row = link.closest("[data-sidebar-rename-row]");
    expect(row).not.toBeNull();
    const clickLink = vi.spyOn(link, "click");

    fireEvent.click(row!);
    expect(clickLink).toHaveBeenCalledOnce();

    fireEvent.click(row!.querySelector("[data-sidebar-thread-trailing]")!);
    expect(clickLink).toHaveBeenCalledTimes(2);

    fireEvent.click(link);
    expect(clickLink).toHaveBeenCalledTimes(2);
  });

  it("does not route a suppressed drag click on the trailing area", () => {
    renderThreadRow({
      options: {
        ...DEFAULT_OPTIONS,
        consumeClickSuppression: vi.fn(() => true),
      },
    });
    const link = screen.getByRole("link", { name: "Open Thread" });
    const clickLink = vi.spyOn(link, "click");
    const trailing = link
      .closest("[data-sidebar-rename-row]")
      ?.querySelector("[data-sidebar-thread-trailing]");
    expect(trailing).not.toBeNull();

    fireEvent.click(trailing!);
    expect(clickLink).not.toHaveBeenCalled();
  });

  it("keeps the parent-thread disclosure caret visible on mobile", () => {
    renderThreadRow({
      thread: createThread({
        title: "Parent thread",
        displayTitle: "Parent thread",
      }),
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: false,
        childCount: 1,
        childActivity: NO_COLLAPSED_CHILD_ACTIVITY,
        onToggleCollapsed: vi.fn(),
      },
    });

    expect(
      screen
        .getByRole("button", { name: "Collapse Parent thread threads" })
        .getAttribute("data-sidebar-hover-actions-mobile"),
    ).toBe("always");
  });

  it.each([
    { isCollapsed: true, expectedHoverReveal: false },
    { isCollapsed: false, expectedHoverReveal: true },
  ])(
    "sets parent-thread disclosure hover reveal to $expectedHoverReveal when collapsed is $isCollapsed",
    ({ expectedHoverReveal, isCollapsed }) => {
      renderThreadRow({
        thread: createThread({
          title: "Parent thread",
          displayTitle: "Parent thread",
        }),
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed,
          childCount: 1,
          childActivity: NO_COLLAPSED_CHILD_ACTIVITY,
          onToggleCollapsed: vi.fn(),
        },
      });

      const toggle = screen.getByRole("button", {
        name: `${isCollapsed ? "Expand" : "Collapse"} Parent thread threads`,
      });
      expect(toggle.classList.contains("bb-sidebar-hover-actions")).toBe(
        expectedHoverReveal,
      );
    },
  );

  it("renders a sticky parent tier with its guide line", () => {
    const { container } = renderThreadRow({
      options: {
        kind: "parent",
        depth: 2,
        isCompact: false,
        isCollapsed: false,
        childCount: 1,
        childActivity: NO_COLLAPSED_CHILD_ACTIVITY,
        stickyLevel: 1,
        onToggleCollapsed: vi.fn(),
      },
    });
    const tier = container.querySelector<HTMLElement>(
      '[data-sidebar-sticky-tier="parent"]',
    );
    expect(tier).not.toBeNull();
    expect(
      tier?.style.getPropertyValue("--bb-sidebar-sticky-parent-level"),
    ).toBe("1");
    expect(tier?.style.paddingLeft).toBe("56px");
    expect(tier?.querySelector('[aria-hidden="true"].w-px')).not.toBeNull();
  });

  it("shows its Command shortcut in place of an active indicator", () => {
    renderThreadRow({
      shortcutKey: "3",
      thread: createThread({ status: "active", runtimeStatus: "active" }),
    });

    const shortcut = screen.getByText("⌘3");
    expect(shortcut.className).toContain("px-1.5");
    expect(shortcut.className).toContain("py-1");
    expect(shortcut.className).toContain("opacity-60");
    expect(renderedIndicators()).toEqual([]);
    expect(
      screen
        .getByRole("link", { name: "Open Thread" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Meta+3");
  });

  it("shows runtime work before workflow and background work", () => {
    renderThreadRow({
      thread: createThread({
        isUnread: false,
        activity: activity({
          workflows: 1,
          backgroundAgents: 1,
          backgroundCommands: 1,
        }),
        runtimeStatus: "active",
      }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
  });

  it("shows the workflow indicator for an idle thread with an active workflow", () => {
    renderThreadRow({
      thread: createThread({
        isUnread: false,
        activity: activity({ workflows: 1 }),
      }),
    });

    expect(renderedIndicators()).toEqual(["workflow"]);
  });

  it.each([
    {
      activityKey: "backgroundAgents" as const,
      indicator: "background-agent",
    },
    {
      activityKey: "backgroundCommands" as const,
      indicator: "background-command",
    },
    { activityKey: "planMode" as const, indicator: "plan-mode" },
    { activityKey: "goals" as const, indicator: "goal" },
  ])(
    "shows the $indicator indicator for $activityKey activity",
    ({ activityKey, indicator }) => {
      renderThreadRow({
        thread: createThread({
          isUnread: false,
          activity: activity({ [activityKey]: 1 }),
        }),
      });

      expect(renderedIndicators()).toEqual([indicator]);
    },
  );

  it("shows workflow before background agent and command work", () => {
    renderThreadRow({
      thread: createThread({
        isUnread: false,
        activity: activity({
          workflows: 1,
          backgroundAgents: 1,
          backgroundCommands: 1,
        }),
      }),
    });

    expect(renderedIndicators()).toEqual(["workflow"]);
  });

  it("shows background agent work before background command work", () => {
    renderThreadRow({
      thread: createThread({
        isUnread: false,
        activity: activity({ backgroundAgents: 1, backgroundCommands: 1 }),
      }),
    });

    expect(renderedIndicators()).toEqual(["background-agent"]);
  });

  it.each([
    "runtimeWorking",
    "workflow",
    "backgroundAgent",
    "backgroundCommand",
    "planMode",
    "goal",
  ] as const)(
    "shows the child-thread icon for collapsed child %s activity",
    (flag) => {
      renderThreadRow({
        thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed: true,
          childCount: 1,
          childActivity: {
            ...NO_COLLAPSED_CHILD_ACTIVITY,
            working: true,
            unread: true,
            [flag]: true,
          },
          onToggleCollapsed: vi.fn(),
        },
      });

      expect(
        screen
          .getByRole("img", { name: "Child threads working" })
          .querySelector("[data-icon]")
          ?.getAttribute("data-icon"),
      ).toBe("ChildThread");
      expect(renderedIndicators()).toEqual([]);
    },
  );

  it.each(
    [
      { status: "idle" as const, lastReadAt: 100 },
      { status: "active" as const, lastReadAt: 100 },
      { status: "active" as const, lastReadAt: null },
    ].flatMap((input) => [
      { ...input, split: false },
      { ...input, split: true },
    ]),
  )(
    "keeps unread and working in one parent status slot ($status, $lastReadAt, split=$split)",
    ({ status, lastReadAt, split }) => {
      const thread = createThread({
        status,
        runtimeStatus: status,
        lastReadAt,
        latestAttentionAt: 400,
      });
      const row = (split ? renderSplitThreadRow : renderThreadRow)({
        thread,
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed: true,
          childCount: 2,
          childActivity: getCollapsedChildActivity([
            createThread({
              id: "child-1",
              status: "active",
              runtimeStatus: "active",
            }),
            createThread({
              id: "child-2",
              activity: activity({ backgroundAgents: 1 }),
            }),
          ]),
          onToggleCollapsed: vi.fn(),
        },
      });
      expect(
        document.querySelectorAll("[data-sidebar-thread-trailing-indicator]"),
      ).toHaveLength(1);
      expect(renderedIndicators()).toEqual([]);
      expect(
        screen.queryByRole("img", {
          name: /Thread working with unread replies$/,
        }) !== null,
      ).toBe(true);
      expect(screen.queryByText("未读")).toBeNull();
      expect(screen.queryByText("子会话")).toBeNull();
      expect(screen.queryByText("处理中")).toBeNull();
      expect(row.inspection.sdkCalls).toEqual([]);
      row.rerenderThreadRow({
        ...thread,
        status: "active",
        runtimeStatus: "active",
      });
      expect(
        screen.getByRole("img", {
          name: /Thread working with unread replies$/,
        }),
      ).not.toBeNull();
      expect(
        document.querySelectorAll("[data-sidebar-thread-trailing-indicator]"),
      ).toHaveLength(1);
      row.rerenderThreadRow({ ...thread, isUnread: false, lastReadAt: 500 });
      expect(
        screen.queryByRole("img", {
          name: /Thread working with unread replies$/,
        }),
      ).toBeNull();
      if (status === "idle") {
        expect(
          screen.getByRole("img", { name: /Child threads working$/ }),
        ).not.toBeNull();
      } else {
        expect(renderedIndicators()).toEqual(split ? [] : ["runtime"]);
      }
    },
  );

  it.each([false, true])(
    "switches from the child status to the parent's own working status (split=%s)",
    (split) => {
      const thread = createThread({ lastReadAt: 1, latestAttentionAt: 1 });
      const childLabel = split
        ? "Thread — open in split; Child threads working"
        : "Child threads working";
      const row = (split ? renderSplitThreadRow : renderThreadRow)({
        thread,
        hiddenDraftThreadIds: ["thr_hidden_child"],
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed: true,
          childCount: 1,
          childActivity: {
            ...NO_COLLAPSED_CHILD_ACTIVITY,
            threadIds: ["thr_hidden_child"],
            working: true,
            runtimeWorking: true,
          },
          onToggleCollapsed: vi.fn(),
        },
      });

      expect(screen.getByRole("img", { name: childLabel })).not.toBeNull();
      row.rerenderThreadRow({
        ...thread,
        status: "active",
        runtimeStatus: "active",
      });
      expect(screen.queryByRole("img", { name: childLabel })).toBeNull();
      if (split) {
        expect(
          screen.getByRole("img", {
            name: "Thread — open in split; Thread working",
          }),
        ).not.toBeNull();
      } else {
        expect(renderedIndicators()).toEqual(["runtime"]);
      }
    },
  );

  it("ignores hidden child activity once the parent is expanded", () => {
    renderThreadRow({
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: false,
        childCount: 1,
        childActivity: {
          ...NO_COLLAPSED_CHILD_ACTIVITY,
          working: true,
          workflow: true,
        },
        onToggleCollapsed: vi.fn(),
      },
    });

    expect(renderedIndicators()).toEqual([]);
  });

  it("shows unread success for an already-unread successful thread on initial load", () => {
    renderThreadRow({
      thread: createThread({
        status: "idle",
        lastReadAt: 1_000,
        latestAttentionAt: 2_000,
      }),
    });

    expect(renderedIndicators()).toEqual(["unread-success"]);
  });

  it("switches directly from working to unread success after finishing", () => {
    const thread = createThread({
      status: "active",
      runtimeStatus: "active",
      lastReadAt: 1_000,
      latestAttentionAt: 1_000,
    });
    const { rerenderThreadRow } = renderThreadRow({ thread });

    expect(renderedIndicators()).toEqual(["runtime"]);

    rerenderThreadRow({
      ...thread,
      status: "idle",
      runtimeStatus: "idle",
      latestAttentionAt: 2_000,
      isUnread: true,
    });

    expect(renderedIndicators()).toEqual(["unread-success"]);
  });

  it("edits the row title inline after a double click and commits on Enter", async () => {
    const slot = renderThreadRow({
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
      sdk: { threads: { update: vi.fn().mockResolvedValue({}) } },
    });

    fireEvent.doubleClick(screen.getByText("Thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Thread");

    fireEvent.change(input, { target: { value: "Renamed thread" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(slot.inspection.sdkCalls).toEqual([
        {
          method: "threads.update",
          args: [{ threadId: "thr_test", title: "Renamed thread" }],
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    });
    expect(screen.getByText("Thread")).not.toBeNull();
  });

  it("navigates instead of renaming when the title is double-tapped on a compact viewport", async () => {
    renderThreadRow({ isCompactViewport: true });
    const link = screen.getByRole("link", { name: "Open Thread" });

    expect(fireEvent.click(link)).toBe(true);
    expect(fireEvent.click(link)).toBe(true);
    fireEvent.doubleClick(screen.getByText("Thread"));
    await act(async () => new Promise(requestAnimationFrame));

    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
  });

  it("does not start a sortable drag while editing the title", async () => {
    const onPointerDown = vi.fn();
    renderThreadRow({
      options: {
        ...DEFAULT_OPTIONS,
        dragBindings: {
          attributes: {
            role: "button",
            tabIndex: 0,
            "aria-disabled": false,
            "aria-pressed": undefined,
            "aria-roledescription": "sortable",
            "aria-describedby": "thread-sortable",
          },
          disabled: false,
          isDragging: false,
          listeners: { onPointerDown },
          setActivatorNodeRef: vi.fn(),
        },
      },
    });

    fireEvent.doubleClick(screen.getByText("Thread"));
    fireEvent.pointerDown(
      await screen.findByRole("textbox", { name: "Thread name" }),
    );

    expect(onPointerDown).not.toHaveBeenCalled();
  });

  it("restores the row when a long press opens its menu and still allows deliberate dragging", async () => {
    const onDragStart = vi.fn();
    const thread = createThread();
    function DraggableThread() {
      const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: thread.id,
      });
      return (
        <ThreadRowHarness
          thread={thread}
          options={{
            ...DEFAULT_OPTIONS,
            dragBindings: {
              attributes,
              listeners,
              setActivatorNodeRef: setNodeRef,
              isDragging,
              disabled: false,
            },
          }}
        />
      );
    }
    function Harness() {
      const { dndContextProps } = useSidebarReorderDnd({
        onDragStart,
        onDragEnd: vi.fn(),
        touchSensor: SidebarTouchSensor,
      });
      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <DndContext {...dndContextProps}>
            <DraggableThread />
          </DndContext>
        </CompactViewportOverrideProvider>
      );
    }
    const slot = renderSlot(
      { component: Harness },
      {},
      {
        sidebarThreads: { threads: [thread], projects: [] },
      },
    );
    const link = screen.getByRole("link", { name: "Open Thread" });
    expect(link).toHaveProperty("draggable", false);
    fireEvent.pointerDown(link, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.touchStart(link, { touches: [{ clientX: 10, clientY: 10 }] });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    expect(
      slot.container.querySelector("[data-sidebar-touch-armed=true]"),
    ).not.toBeNull();
    fireEvent.contextMenu(link);
    expect(await screen.findByRole("menu")).not.toBeNull();
    expect(
      slot.container.querySelector("[data-sidebar-touch-armed-chip]"),
    ).toBeNull();
    expect(onDragStart).not.toHaveBeenCalled();
    fireEvent.touchMove(link, { touches: [{ clientX: 26, clientY: 10 }] });
    await waitFor(() => expect(onDragStart).toHaveBeenCalledTimes(1));
    expect(
      screen
        .getByTestId("bb-thread-actions-context-menu")
        .getAttribute("data-dragging"),
    ).toBe("true");
    fireEvent.touchEnd(link, { touches: [] });
  });

  it("starts touch reordering from the thread row", () => {
    const onTouchStart = vi.fn();
    renderThreadRow({
      options: {
        ...DEFAULT_OPTIONS,
        dragBindings: {
          attributes: {
            role: "button",
            tabIndex: 0,
            "aria-disabled": false,
            "aria-pressed": undefined,
            "aria-roledescription": "sortable",
            "aria-describedby": "thread-sortable",
          },
          disabled: false,
          isDragging: false,
          listeners: { onTouchStart },
          setActivatorNodeRef: vi.fn(),
        },
      },
    });

    fireEvent.touchStart(screen.getByRole("link", { name: "Open Thread" }));
    expect(onTouchStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Reorder Thread" })).toBeNull();
  });

  it("suppresses the click that follows a drag and drops the suppression afterwards", () => {
    const consumeClickSuppression = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const slot = renderThreadRow({
      options: { ...DEFAULT_OPTIONS, consumeClickSuppression },
    });
    const link = screen.getByRole("link", { name: "Open Thread" });

    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link, { metaKey: true })).toBe(false);
    expect(consumeClickSuppression).toHaveBeenCalledTimes(2);
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_test", options: { split: true } },
    ]);
  });

  it("starts a rename from a second click after the row remounts", async () => {
    const thread = createThread();
    const { rerenderThreadRow } = renderThreadRow({ thread });
    const link = screen.getByRole("link", { name: "Open Thread" });

    fireEvent.click(link, { detail: 1 });
    rerenderThreadRow(thread);
    fireEvent.click(screen.getByRole("link", { name: "Open Thread" }), {
      detail: 1,
    });

    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Thread");
  });

  it.each(["touch", "pen", "mouse"])(
    "only renames wide-viewport double clicks from a mouse (%s)",
    (pointerType) => {
      renderThreadRow({ isCompactViewport: false });
      const link = screen.getByRole("link", { name: "Open Thread" });
      fireEvent.pointerDown(link, { pointerType });
      expect(fireEvent.click(link, { detail: 1 })).toBe(true);
      fireEvent.pointerDown(link, { pointerType });
      expect(fireEvent.click(link, { detail: 2 })).toBe(
        pointerType !== "mouse",
      );
      fireEvent.doubleClick(link);
      const editor = screen.queryByRole("textbox", { name: "Thread name" });
      if (pointerType === "mouse")
        expect(editor).toHaveProperty("value", "Thread");
      else expect(editor).toBeNull();
    },
  );
});
