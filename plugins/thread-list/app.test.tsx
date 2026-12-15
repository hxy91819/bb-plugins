// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import * as pluginSdk from "@get-bb/plugin-sdk/app";
import {
  definePluginApp,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import {
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
} from "./app/preferences/preferences-sync.js";
import {
  defaultPreferences,
  type PreferenceValues,
} from "./shared/preferences.js";

vi.mock(import("@get-bb/plugin-sdk/app"), async (importOriginal) => ({
  ...(await importOriginal()),
}));

const app = await loadPluginApp(() => import("./app"));
const registration = app.threadLists[0];
if (!registration) throw new Error("thread-list slot not registered");

const PERSONAL_PROJECT_ID = "proj_personal";

const PROJECTS = [
  makePluginProject({
    id: PERSONAL_PROJECT_ID,
    name: "Personal",
    isPersonal: true,
  }),
  makePluginProject({ id: "proj_app", name: "App" }),
  makePluginProject({ id: "proj_web", name: "Web" }),
];

const SECTIONS = [
  { id: "sec_later", name: "Later", createdAt: 1, updatedAt: 1 },
  { id: "sec_review", name: "Review", createdAt: 2, updatedAt: 2 },
];

const THREADS = [
  makeSidebarThread({
    id: "thr_pinned",
    projectId: "proj_app",
    title: "Pinned thread",
    isPinned: true,
    pinnedAt: 10,
    pinSortKey: "a",
    createdAt: 10,
    updatedAt: 10,
    latestAttentionAt: 10,
  }),
  makeSidebarThread({
    id: "thr_parent",
    projectId: "proj_app",
    title: "Parent thread",
    createdAt: 8,
    updatedAt: 8,
    latestAttentionAt: 8,
  }),
  makeSidebarThread({
    id: "thr_child",
    projectId: "proj_app",
    title: "Child thread",
    parentThreadId: "thr_parent",
    createdAt: 7,
    updatedAt: 7,
    latestAttentionAt: 7,
  }),
  makeSidebarThread({
    id: "thr_later",
    projectId: "proj_web",
    title: "Later thread",
    sectionId: "sec_later",
    createdAt: 6,
    updatedAt: 6,
    latestAttentionAt: 6,
    host: { id: "host_laptop", name: "Laptop" },
    environment: {
      id: "env_web",
      name: null,
      branchName: "main",
      path: null,
      providerId: null,
      isWorktree: false,
      workspaceDisplayKind: "other",
    },
  }),
  makeSidebarThread({
    id: "thr_personal",
    projectId: PERSONAL_PROJECT_ID,
    title: "Personal thread",
    createdAt: 5,
    updatedAt: 5,
    latestAttentionAt: 5,
  }),
];

const CONTINUED_THREAD = makeSidebarThread({
  id: "thr_continued",
  projectId: "proj_app",
  title: "Automation: existing user thread",
  lastReadAt: 300,
});
const AUTOMATION_ROOT = makeSidebarThread({
  id: "thr_scheduled",
  projectId: "proj_app",
  title: "Scheduled run",
  originPluginId: "automations",
  pinnedAt: 35,
  sectionId: "sec_review",
  latestAttentionAt: 20,
});
const AUTOMATION_GRANDCHILD = makeSidebarThread({
  id: "thr_grandchild",
  projectId: "proj_web",
  title: "Grandchild run",
  parentThreadId: "thr_child_run",
  runtimeStatus: "active",
  latestAttentionAt: 40,
});
const AUTOMATION_CHILD = makeSidebarThread({
  id: "thr_child_run",
  projectId: "proj_app",
  title: "Child run",
  parentThreadId: "thr_hidden",
  runtimeStatus: "error",
  latestAttentionAt: 30,
  lastReadAt: 30,
});
const AUTOMATION_FIXTURES = [
  CONTINUED_THREAD,
  AUTOMATION_GRANDCHILD,
  AUTOMATION_CHILD,
  makeSidebarThread({
    id: "thr_hidden",
    projectId: "proj_app",
    title: "Hidden automation helper",
    parentThreadId: AUTOMATION_ROOT.id,
    isHidden: true,
    latestAttentionAt: 60,
  }),
  AUTOMATION_ROOT,
];

function automationSidebarFixture(): RenderSlotOptions["sidebarThreads"] {
  return {
    projects: PROJECTS,
    sections: SECTIONS,
    threads: [...THREADS, ...AUTOMATION_FIXTURES],
  };
}

function props(): PluginThreadListProps {
  return {
    activeThreadId: null,
    activeProjectId: null,
    isCompactViewport: false,
    onNavigate: vi.fn(),
    searchQuery: "",
  };
}

function renderList(
  preferences: Partial<PreferenceValues>,
  options: RenderSlotOptions = {},
  activeThreadId: string | null = null,
) {
  return renderSlot(
    registration,
    { ...props(), activeThreadId },
    {
      sidebarThreads: {
        projects: PROJECTS,
        sections: SECTIONS,
        threads: THREADS,
      },
      rpc: {
        listPreferences: () => ({
          preferences: { ...defaultPreferences(), ...preferences },
        }),
        setPreference: (input: unknown) => input,
      },
      ...options,
      sdk: {
        ...options.sdk,
        threads: { list: async () => [], ...options.sdk?.threads },
      },
    },
  );
}

function sectionHeaders(): string[] {
  return Array.from(
    document.querySelectorAll('[data-sidebar-sticky-tier="label"] [title]'),
    (element) => element.getAttribute("title") ?? "",
  );
}

function threadIds(): string[] {
  return Array.from(
    document.querySelectorAll("[data-sidebar-thread-id]"),
    (element) => element.getAttribute("data-sidebar-thread-id") ?? "",
  );
}

function automationSection(): HTMLElement | null {
  return (
    screen
      .queryByTitle("Automations")
      ?.closest<HTMLElement>("[data-sidebar-sticky-group]") ?? null
  );
}

async function findAutomationSection(): Promise<HTMLElement> {
  await screen.findByTitle("Automations");
  return automationSection()!;
}

function automationToggle(section: HTMLElement): HTMLElement {
  return within(section).getByRole("button", {
    name: /^(Expand|Collapse) Automations section$/,
  });
}

function automationThreadIds(): string[] {
  const section = automationSection();
  if (!section) return [];
  return Array.from(
    section.querySelectorAll("[data-sidebar-thread-id]"),
    (element) => element.getAttribute("data-sidebar-thread-id") ?? "",
  );
}

function mainThreadIds(): string[] {
  const automation = new Set(automationThreadIds());
  return threadIds().filter((id) => !automation.has(id));
}

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
});

function renderActivity(icon = "animate-spin", shine = "animate-shine") {
  const { container: panel, getByText } = render(
    <>
      <style>{`.${icon} { animation: spin 1s linear infinite; }
        .${shine} { mask-image: linear-gradient(red, blue); }`}</style>
      <div data-bb-plugin="thread-list-extras">
        <span className={icon}>Running</span>
      </div>
      <div data-thread-window="test">
        <span className={shine}>Working</span>
      </div>
      <span className={icon}>Unrelated</span>
    </>,
  );
  const activity = () => ({
    animation: getComputedStyle(getByText("Running")).animation,
    mask: getComputedStyle(getByText("Working")).maskImage,
  });
  const original = activity();
  expect(original.animation).toContain("spin");
  expect(original.mask).toContain("gradient");
  return { panel, getByText, activity, original };
}

const still = { animation: "none", mask: "none" };

describe("thread-list plugin", () => {
  it("loads more on demand and keeps the first page visible while retrying", async () => {
    setPreferencesMirrorStorageForTest(null);
    const useThreads = pluginSdk.experimental_useSidebarThreads;
    let failPage!: () => void;
    const firstFetch = new Promise<void>((resolve) => {
      failPage = resolve;
    });
    const request = vi.fn(() => firstFetch);
    const hook = vi
      .spyOn(pluginSdk, "experimental_useSidebarThreads")
      .mockImplementation(function usePagedThreads(options) {
        const state = useThreads(options);
        const [phase, setPhase] = useState("ready");
        if (
          !options ||
          !("experimental_paginateActive" in options) ||
          !options.experimental_paginateActive
        )
          return state;
        return {
          ...state,
          threads:
            phase === "done"
              ? [...state.threads, ...AUTOMATION_FIXTURES]
              : state.threads,
          experimental_page: {
            hasNextPage: phase !== "done",
            isFetchingNextPage: phase === "loading",
            isFetchNextPageError: phase === "failed",
            async fetchNextPage() {
              setPhase("loading");
              await request();
              setPhase(phase === "failed" ? "done" : "failed");
            },
          },
        };
      });
    try {
      renderList({
        organizationMode: "chronological",
        separateAutomationThreads: true,
      });
      const more = await screen.findByRole("button", {
        name: "Load more threads",
      });
      expect(more.textContent).toBe("Show more");
      expect(request).not.toHaveBeenCalled();
      expect(threadIds()).toContain("thr_parent");
      fireEvent.click(more);
      expect(more.hasAttribute("disabled")).toBe(true);
      fireEvent.click(more);
      expect(request).toHaveBeenCalledTimes(1);
      await act(async () => failPage());
      expect(more.textContent).toBe("Retry loading");
      expect(threadIds()).toContain("thr_parent");
      fireEvent.click(more);
      await findAutomationSection();
      expect(threadIds()).toContain("thr_parent");
      expect(mainThreadIds()).toContain(CONTINUED_THREAD.id);
      expect(
        screen.queryByRole("button", { name: "Load more threads" }),
      ).toBeNull();
      expect(hook.mock.calls.every(([options]) => options !== undefined)).toBe(
        true,
      );
    } finally {
      hook.mockRestore();
    }
  });

  it.each([
    { organizationMode: "project" },
    { organizationMode: "machine" },
    { groupByReadStatus: true },
    { sortDirection: "ascending" },
    { chronologicalSort: "created" },
    { threadLifecycles: ["active", "archived"] },
  ] satisfies Partial<PreferenceValues>[])(
    "requests full data for %o",
    async (preferences) => {
      setPreferencesMirrorStorageForTest(null);
      const hook = vi.spyOn(pluginSdk, "experimental_useSidebarThreads");
      try {
        renderList(preferences);
        await waitFor(() => expect(threadIds()).toContain("thr_parent"));
        expect(hook).toHaveBeenLastCalledWith(
          expect.objectContaining({
            experimental_paginateActive: false,
            experimental_enabled: true,
          }),
        );
      } finally {
        hook.mockRestore();
      }
    },
  );

  it("applies the local motion switch immediately and remembers it after reload", async () => {
    const pluginId = "motion-test";
    const section = app.settingsSections.find((item) => item.id === "motion");
    if (!section) throw new Error("Missing motion settings");
    const { activity, original } = renderActivity();
    for (const enabled of [false, true]) {
      const scripts = await mountPluginContentScripts(app, { pluginId });
      const slot = renderSlot(section, {}, { pluginId });
      try {
        const control = slot.getByRole("switch", { name: "Reduce motion" });
        expect(control.getAttribute("aria-checked")).toBe(String(enabled));
        expect(activity()).toEqual(enabled ? still : original);
        fireEvent.click(control);
        expect(control.getAttribute("aria-checked")).toBe(String(!enabled));
        expect(activity()).toEqual(enabled ? original : still);
      } finally {
        slot.lifecycle.unmount();
        await scripts.lifecycle.dispose();
      }
      expect(activity()).toEqual(original);
    }
    localStorage.removeItem(`bb.${pluginId}.reduceMotion`);
  });

  it("defaults to reduced motion on touch and follows other tabs without overriding system reduction", async () => {
    const pluginId = "motion-touch";
    const key = `bb.${pluginId}.reduceMotion`;
    const section = app.settingsSections.find((item) => item.id === "motion");
    if (!section) throw new Error("Missing motion settings");
    const { activity, original } = renderActivity();
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media === "(pointer: coarse)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const scripts = await mountPluginContentScripts(app, { pluginId });
    const slot = renderSlot(section, {}, { pluginId });
    const matchingStyles = document.createElement("style");
    const applyMedia = (query: string) => {
      matchingStyles.textContent = Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules))
        .filter(
          (rule) =>
            rule instanceof CSSMediaRule &&
            Array.from(rule.media).includes(query),
        )
        .flatMap((rule) =>
          rule instanceof CSSMediaRule
            ? Array.from(rule.cssRules, (item) => item.cssText)
            : [],
        )
        .join("\n");
    };
    try {
      document.head.appendChild(matchingStyles);
      const control = slot.getByRole("switch", { name: "Reduce motion" });
      expect(control.getAttribute("aria-checked")).toBe("true");
      applyMedia("(pointer: coarse)");
      expect(activity()).toEqual(still);
      fireEvent.click(control);
      applyMedia("(pointer: coarse)");
      expect(activity()).toEqual(original);
      applyMedia("(prefers-reduced-motion: reduce)");
      expect(activity()).toEqual(still);
      matchingStyles.remove();
      localStorage.setItem(key, "true");
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", { key, newValue: "true" }),
        );
      });
      expect(control.getAttribute("aria-checked")).toBe("true");
      expect(activity()).toEqual(still);
    } finally {
      matchingStyles.remove();
      slot.lifecycle.unmount();
      await scripts.lifecycle.dispose();
      vi.unstubAllGlobals();
      localStorage.removeItem(key);
    }
  });

  it("keeps the motion switch usable when browser storage rejects writes", async () => {
    const pluginId = "motion-private";
    const section = app.settingsSections.find((item) => item.id === "motion");
    if (!section) throw new Error("Missing motion settings");
    const scripts = await mountPluginContentScripts(app, { pluginId });
    const slot = renderSlot(section, {}, { pluginId });
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    try {
      const control = slot.getByRole("switch", { name: "Reduce motion" });
      fireEvent.click(control);
      expect(control.getAttribute("aria-checked")).toBe("true");
      expect(slot.getByRole("status").textContent).toContain(
        "until you reload",
      );
    } finally {
      write.mockRestore();
      slot.lifecycle.unmount();
      await scripts.lifecycle.dispose();
    }
  });

  it.each([
    ["animate-spin", "animate-shine"],
    ["bb-motion-spin", "bb-motion-shine"],
    ["bb-motion-pulse", "bb-motion-shine"],
  ])(
    "stops hidden %s and %s and restores host motion on reopen and unload",
    async (icon, shine) => {
      const { panel, getByText, activity, original } = renderActivity(
        icon,
        shine,
      );
      const unrelated = getComputedStyle(getByText("Unrelated")).animation;
      const scripts = await mountPluginContentScripts(app, {
        pluginId: "thread-list-extras",
      });
      try {
        panel.setAttribute("inert", "");
        expect(activity()).toEqual({ animation: "none", mask: "none" });
        expect(getComputedStyle(getByText("Unrelated")).animation).toBe(
          unrelated,
        );
        panel.removeAttribute("inert");
        expect(activity()).toEqual(original);
        panel.dataset.state = "collapsed";
        expect(activity()).toEqual({ animation: "none", mask: "none" });
      } finally {
        await scripts.lifecycle.dispose();
      }
      expect(activity()).toEqual(original);
    },
  );

  it.each([
    { organizationMode: "project" },
    { organizationMode: "machine" },
    { organizationMode: "chronological" },
    { organizationMode: "chronological", groupByReadStatus: true },
    { organizationMode: "fixture/owner" },
  ] as const)(
    "separates automation runs from the main list with %o",
    async (preferences) => {
      setPreferencesMirrorStorageForTest(null);
      const adapter = await loadPluginApp(
        definePluginApp((plugin) => {
          plugin.slots.experimental_threadListGrouping({
            id: "owner",
            title: "By owner",
            projection: () => ({
              status: "ready",
              group: { key: "owner", label: "Owner" },
            }),
          });
        }),
      );
      renderList(preferences, {
        sidebarThreads: automationSidebarFixture(),
        experimental_threadListPlugins: [
          { pluginId: "fixture", registrations: adapter },
        ],
      });

      const section = await findAutomationSection();
      expect(sectionHeaders()[0]).toBe("Automations");
      const entry = automationToggle(section);
      expect(entry.getAttribute("aria-expanded")).toBe("false");
      expect(threadIds()).toContain(CONTINUED_THREAD.id);
      expect(threadIds()).toContain("thr_pinned");
      if (preferences.organizationMode === "fixture/owner") {
        expect(await screen.findByTitle("Owner")).not.toBeNull();
      }
      const automationTitles = [
        "Grandchild run",
        "Child run",
        AUTOMATION_ROOT.displayTitle,
        "Hidden automation helper",
      ];
      for (const title of automationTitles) {
        expect(screen.queryByText(title, { exact: true })).toBeNull();
      }

      fireEvent.click(entry);
      expect([...automationThreadIds()].sort()).toEqual(
        [AUTOMATION_ROOT.id, "thr_child_run", "thr_grandchild"].sort(),
      );
      expect(mainThreadIds()).not.toContain(AUTOMATION_ROOT.id);
      expect(mainThreadIds()).toContain(CONTINUED_THREAD.id);
      const grandchild = section.querySelector<HTMLAnchorElement>(
        '[data-sidebar-thread-id="thr_grandchild"]',
      )!;
      expect(grandchild.getAttribute("href")).toBe(
        "/projects/proj_web/threads/thr_grandchild",
      );
    },
  );

  it("removes the unread completion indicator from a regular collapsed group and restores it when separation is turned off", async () => {
    setPreferencesMirrorStorageForTest(null);
    const readPin = makeSidebarThread({
      id: "thr_read_pin",
      projectId: "proj_app",
      title: "Read pinned thread",
      pinnedAt: 1,
      lastReadAt: 100,
    });
    const { rpcCalls } = renderList(
      { collapsedSections: ["pinned"] },
      {
        sidebarThreads: {
          projects: PROJECTS,
          threads: [
            readPin,
            CONTINUED_THREAD,
            AUTOMATION_ROOT,
            {
              ...AUTOMATION_CHILD,
              parentThreadId: AUTOMATION_ROOT.id,
              runtimeStatus: "idle",
            },
            { ...AUTOMATION_GRANDCHILD, runtimeStatus: "idle" },
          ],
        },
      },
    );

    const entry = await findAutomationSection();
    const pinned = screen
      .getByTitle("Pinned")
      .closest<HTMLElement>("[data-sidebar-sticky-group]")!;
    const completion = () =>
      pinned.querySelector('[data-thread-status-glyph="unread-success"]');
    expect(completion()).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^Pinned actions/ }),
      {
        button: 0,
        pointerType: "mouse",
      },
    );
    fireEvent.keyDown(
      await screen.findByRole("menuitem", { name: "Organize" }),
      { key: "ArrowRight" },
    );
    const toggle = await screen.findByRole("menuitemcheckbox", {
      name: "Separate automation threads",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(entry.isConnected).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await waitFor(() =>
      expect(rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "setPreference",
          input: { key: "separateAutomationThreads", value: false },
        }),
      ),
    );
    fireEvent.keyDown(toggle, { key: "Escape" });
    const collapse = within(pinned).queryByRole("button", {
      name: "Collapse Pinned section",
    });
    if (collapse) fireEvent.click(collapse);
    expect(completion()).not.toBeNull();
    fireEvent.click(
      within(pinned).getByRole("button", {
        name: "Expand Pinned section",
      }),
    );
    expect(
      await screen.findByText(AUTOMATION_ROOT.displayTitle),
    ).not.toBeNull();
    expect(screen.getByText(AUTOMATION_CHILD.displayTitle)).not.toBeNull();
    expect(screen.getByText(AUTOMATION_GRANDCHILD.displayTitle)).not.toBeNull();
    expect(screen.getByText("Read pinned thread")).not.toBeNull();
    expect(screen.getByText(CONTINUED_THREAD.displayTitle)).not.toBeNull();
    expect(automationSection()).toBeNull();
  });

  it("classifies a thread through missing archived ancestors without rendering them or flashing the child in the main list", async () => {
    setPreferencesMirrorStorageForTest(null);
    const child = makeSidebarThread({
      id: "thr_visible",
      projectId: "proj_app",
      title: "Visible descendant",
      parentThreadId: "thr_archived_middle",
    });
    const archived = makeSidebarThread({
      id: "thr_archived",
      projectId: "proj_app",
      title: "Archived automation in this page",
      originPluginId: "automations",
      archivedAt: 500,
    });
    const hidden = makeSidebarThread({
      id: "thr_archived_hidden",
      projectId: "proj_app",
      title: "Hidden archived automation",
      originPluginId: "automations",
      archivedAt: 400,
      isHidden: true,
    });
    let resolveRoot!: (row: ReturnType<typeof makeThreadResponse>) => void;
    const pendingRoot = new Promise<ReturnType<typeof makeThreadResponse>>(
      (resolve) => {
        resolveRoot = resolve;
      },
    );
    renderList(
      { threadLifecycles: ["active", "archived"] },
      {
        sidebarThreads: {
          projects: PROJECTS,
          threads: [archived, child, hidden, CONTINUED_THREAD],
          experimental_archived: {
            status: "ready",
            hasNextPage: true,
            isFetchingNextPage: false,
            isFetchNextPageError: false,
            fetchNextPage: vi.fn(),
          },
        },
        sdk: {
          threads: {
            get: async ({ threadId }) =>
              threadId === "thr_archived_middle"
                ? makeThreadResponse({
                    id: threadId,
                    archivedAt: 400,
                    parentThreadId: "thr_archived_root",
                  })
                : pendingRoot,
          },
        },
      },
    );
    const section = await findAutomationSection();
    expect(mainThreadIds()).toEqual([CONTINUED_THREAD.id]);
    fireEvent.click(automationToggle(section));
    expect(automationThreadIds()).toEqual([archived.id]);
    await act(async () =>
      resolveRoot(
        makeThreadResponse({
          id: "thr_archived_root",
          archivedAt: 400,
          originPluginId: "automations",
        }),
      ),
    );
    expect(await within(section).findByText(child.displayTitle)).not.toBeNull();
    expect(mainThreadIds()).toEqual([CONTINUED_THREAD.id]);
    expect([...automationThreadIds()].sort()).toEqual(
      [archived.id, child.id].sort(),
    );
    expect(
      screen.getByRole("button", { name: "Load more archived threads" }),
    ).not.toBeNull();
  });

  it("reveals a directly opened automation thread and still allows the group to be collapsed", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList(
      {},
      { sidebarThreads: automationSidebarFixture() },
      AUTOMATION_GRANDCHILD.id,
    );

    const section = await findAutomationSection();
    const entry = automationToggle(section);
    expect(entry.getAttribute("aria-expanded")).toBe("true");
    expect(automationThreadIds()).toContain(AUTOMATION_GRANDCHILD.id);

    fireEvent.click(entry);
    expect(automationThreadIds()).toEqual([]);
    expect(entry.getAttribute("aria-expanded")).toBe("false");
  });

  it("renews the ancestry timeout and cancels retries on unmount without AbortSignal.any", async () => {
    setPreferencesMirrorStorageForTest(null);
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Reflect.deleteProperty(AbortSignal, "any");
    vi.useFakeTimers();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
          () => controller.abort(new DOMException("", "TimeoutError")),
          ms,
        );
        return controller.signal;
      });
    try {
      const attempts: AbortSignal[] = [];
      const get = ({ signal }: { signal?: AbortSignal }) => {
        if (!signal) throw new Error("Missing lookup signal");
        attempts.push(signal);
        if (attempts.length === 1) return Promise.reject(new Error("Offline"));
        return new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      };
      const child = makeSidebarThread({
        id: "thr_timeout_child",
        projectId: "proj_app",
        title: "Checking parent",
        parentThreadId: "thr_timeout_parent",
      });
      renderList(
        {},
        {
          sidebarThreads: { projects: PROJECTS, threads: [child] },
          sdk: { threads: { get } },
        },
      );
      expect(attempts).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(6999));
      expect(attempts).toHaveLength(2);
      expect(attempts[0].aborted).toBe(false);
      expect(attempts[1].aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(2001));
      expect(attempts[1].reason.name).toBe("TimeoutError");
      expect(attempts).toHaveLength(3);
      expect(attempts[2].aborted).toBe(false);
      cleanup();
      expect(attempts[2].reason.name).toBe("AbortError");
      await vi.advanceTimersByTimeAsync(30000);
      expect(attempts[0].aborted).toBe(false);
      expect(attempts).toHaveLength(3);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
      if (any) Object.defineProperty(AbortSignal, "any", any);
    }
  });

  it("retries a transient ancestry lookup failure without flashing the automation descendant in the main list", async () => {
    setPreferencesMirrorStorageForTest(null);
    const child = makeSidebarThread({
      id: "thr_retry_child",
      projectId: "proj_app",
      title: "Automation child after retry",
      parentThreadId: "thr_retry_root",
    });
    const root = makeThreadResponse({
      id: "thr_retry_root",
      archivedAt: 400,
      originPluginId: "automations",
    });
    const get = vi
      .fn(async () => root)
      .mockRejectedValueOnce(new Error("Network unavailable"));
    renderList(
      {},
      {
        sidebarThreads: {
          projects: PROJECTS,
          threads: [child, CONTINUED_THREAD],
        },
        sdk: { threads: { get } },
      },
    );

    const checking = await screen.findByText("Checking thread ancestry…");
    expect(checking.getAttribute("role")).toBe("status");
    expect(threadIds()).toEqual([CONTINUED_THREAD.id]);
    await screen.findByTitle("Automations", {}, { timeout: 3500 });
    const section = automationSection()!;
    fireEvent.click(automationToggle(section));
    expect(within(section).getByText(child.displayTitle)).not.toBeNull();
    expect(mainThreadIds()).toEqual([CONTINUED_THREAD.id]);
    expect(screen.queryByText("Checking thread ancestry…")).toBeNull();
  });

  it.each([false, true])(
    "restores a regular thread to the main list after checking a missing parent (deleted: %s)",
    async (deleted) => {
      setPreferencesMirrorStorageForTest(null);
      const child = makeSidebarThread({
        id: "thr_regular_child",
        projectId: "proj_app",
        title: "Ordinary child with an unloaded parent",
        parentThreadId: "thr_regular_parent",
      });
      let resolve!: () => void;
      const parentReady = new Promise<void>((done) => {
        resolve = done;
      });
      renderList(
        {},
        {
          sidebarThreads: {
            projects: PROJECTS,
            threads: [child, CONTINUED_THREAD],
          },
          sdk: {
            threads: {
              get: async ({ threadId }) => {
                await parentReady;
                if (deleted)
                  throw Object.assign(new Error("Thread not found"), {
                    code: "thread_not_found",
                  });
                return makeThreadResponse({ id: threadId, archivedAt: 400 });
              },
            },
          },
        },
      );

      expect(
        (await screen.findByText("Checking thread ancestry…")).getAttribute(
          "role",
        ),
      ).toBe("status");
      expect(threadIds()).toEqual([CONTINUED_THREAD.id]);
      await act(async () => resolve());
      expect(await screen.findByText(child.displayTitle)).not.toBeNull();
      expect(threadIds()).toContain(child.id);
      expect(screen.queryByText("Checking thread ancestry…")).toBeNull();
      expect(automationSection()).toBeNull();
    },
  );

  it("shows the navigation skeleton until preferences load", () => {
    setPreferencesMirrorStorageForTest(null);
    renderSlot(registration, props(), {
      sidebarThreads: {
        projects: PROJECTS,
        sections: SECTIONS,
        threads: THREADS,
      },
      rpc: { listPreferences: () => new Promise(() => undefined) },
    });
    expect(screen.getByLabelText("Loading sidebar navigation")).not.toBeNull();
    expect(threadIds()).toEqual([]);
  });

  it("renders pinned, custom sections, and loose threads in chronological mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    const { rpcCalls } = renderList({ organizationMode: "chronological" });

    await screen.findByText("Pinned thread");
    expect(rpcCalls.map((call) => call.method)).toEqual(["listPreferences"]);
    expect(sectionHeaders()).toEqual(["Pinned", "Later", "Review", "Threads"]);
    expect(threadIds()).toEqual([
      "thr_pinned",
      "thr_later",
      "thr_parent",
      "thr_child",
      "thr_personal",
    ]);
    expect(
      screen.getByRole("button", { name: "Collapse Parent thread threads" }),
    ).not.toBeNull();
  });

  it("groups pinned worktree roots when environment grouping is enabled", async () => {
    setPreferencesMirrorStorageForTest(null);
    const environment = {
      id: "env_review",
      name: "Reviewer worktree group",
      branchName: "review",
      path: null,
      providerId: null,
      isWorktree: true,
      workspaceDisplayKind: "managed-worktree" as const,
    };
    const pinnedWorktreeThreads = [
      makeSidebarThread({
        id: "thr_worktree_a",
        projectId: "proj_app",
        title: "Worktree root A",
        pinnedAt: 20,
        pinSortKey: "a",
        environment,
      }),
      makeSidebarThread({
        id: "thr_worktree_b",
        projectId: "proj_app",
        title: "Worktree root B",
        pinnedAt: 19,
        pinSortKey: "b",
        environment,
      }),
    ];
    renderList(
      {
        organizationMode: "chronological",
        environmentGrouping: true,
      },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: [...THREADS, ...pinnedWorktreeThreads],
        },
      },
    );

    const environmentGroup = (
      await screen.findByText("Reviewer worktree group")
    ).closest("[data-sidebar-sticky-group]");
    expect(environmentGroup).not.toBeNull();
    expect(
      within(environmentGroup as HTMLElement).getByText("Worktree root A"),
    ).not.toBeNull();
    expect(
      within(environmentGroup as HTMLElement).getByText("Worktree root B"),
    ).not.toBeNull();
  });

  it("groups threads by machine in machine mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ organizationMode: "machine" });

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual(["Pinned", "Laptop", "No machine"]);
    const laptop = screen
      .getByTitle("Laptop")
      .closest("[data-sidebar-sticky-group]");
    expect(laptop).not.toBeNull();
    expect(
      within(laptop as HTMLElement).getByText("Later thread"),
    ).not.toBeNull();
    const noMachine = screen
      .getByTitle("No machine")
      .closest("[data-sidebar-sticky-group]");
    expect(
      within(noMachine as HTMLElement).getByText("Personal thread"),
    ).not.toBeNull();
  });

  it("opens the composer on the machine named by its section", async () => {
    setPreferencesMirrorStorageForTest(null);
    const { inspection } = renderList({ organizationMode: "machine" });

    fireEvent.click(
      await screen.findByRole("button", { name: "New thread in Laptop" }),
    );

    expect(inspection.navigateCalls).toContainEqual({
      method: "toCompose",
      options: {
        hostId: "host_laptop",
        placement: { sectionId: null, pinned: false },
        focusPrompt: true,
      },
    });
  });

  it("shows a machine section before it has any threads", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList(
      { organizationMode: "machine" },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: THREADS,
          experimental_hosts: [
            { id: "host_laptop", name: "Laptop" },
            { id: "host_empty", name: "Studio Mac" },
          ],
        },
      },
    );

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual([
      "Pinned",
      "Laptop",
      "Studio Mac",
      "No machine",
    ]);
  });

  it("groups threads by project in project mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ organizationMode: "project" });

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual(["Pinned", "App", "Web", "Threads"]);
    const appGroup = screen
      .getByTitle("App")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(appGroup).getByText("Parent thread")).not.toBeNull();
    expect(within(appGroup).getByText("Child thread")).not.toBeNull();
    const webGroup = screen
      .getByTitle("Web")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(webGroup).getByText("Later thread")).not.toBeNull();
    const threadsGroup = screen
      .getByTitle("Threads")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(threadsGroup).getByText("Personal thread")).not.toBeNull();
  });

  it("keys its slot and preferences mirror by its own plugin id", async () => {
    window.localStorage.clear();
    expect(registration.id).toBe("thread-list");
    renderList({ organizationMode: "machine" }, { pluginId: "thread-list" });

    await screen.findByText("Pinned thread");
    expect(
      JSON.parse(
        window.localStorage.getItem("bb.thread-list.preferences.v1") ?? "{}",
      ).organizationMode,
    ).toBe("machine");
    window.localStorage.clear();
  });

  it.each([true, false])(
    "renders personal rows once with standard projects: %s",
    async (includeStandardProjects) => {
      setPreferencesMirrorStorageForTest(null);
      renderList(
        { organizationMode: "project" },
        {
          sidebarThreads: {
            projects: includeStandardProjects
              ? PROJECTS
              : PROJECTS.filter((project) => project.isPersonal),
            sections: [],
            threads: THREADS.filter(
              (thread) => thread.projectId === PERSONAL_PROJECT_ID,
            ),
          },
        },
      );

      await screen.findByTitle("Threads");
      expect(threadIds()).toEqual(["thr_personal"]);
      expect(sectionHeaders()).toEqual(
        includeStandardProjects ? ["App", "Web", "Threads"] : ["Threads"],
      );
    },
  );

  it("switches the active thread without resolving decorations again for unrelated rows", async () => {
    setPreferencesMirrorStorageForTest(null);
    const List = registration.component;
    const listProps = props();
    const decorations = vi.spyOn(
      pluginSdk,
      "experimental_useThreadRowDecorations",
    );
    try {
      renderSlot(
        {
          component() {
            const [active, setActive] = useState("thr_parent");
            return (
              <>
                <button onClick={() => setActive("thr_child")}>
                  Switch thread
                </button>
                <List {...listProps} activeThreadId={active} />
              </>
            );
          },
        },
        {},
        {
          sidebarThreads: {
            projects: PROJECTS,
            sections: SECTIONS,
            threads: THREADS,
          },
          sdk: { threads: { list: async () => [] } },
          rpc: {
            listPreferences: () => ({
              preferences: {
                ...defaultPreferences(),
                organizationMode: "chronological",
              },
            }),
          },
        },
      );
      await screen.findByRole("link", {
        name: "Open Personal thread in Personal",
      });
      const calls = () =>
        new Set(decorations.mock.calls.map(([thread]) => thread.id));
      const selected = () =>
        document
          .querySelector(".bb-sidebar-selected-row [data-sidebar-thread-id]")
          ?.getAttribute("data-sidebar-thread-id");
      expect(selected()).toBe("thr_parent");
      expect(calls()).toContain("thr_personal");
      decorations.mockClear();
      fireEvent.click(screen.getByText("Switch thread"));
      expect(selected()).toBe("thr_child");
      expect(calls()).toEqual(new Set(["thr_parent", "thr_child"]));
    } finally {
      decorations.mockRestore();
    }
  });

  it("calls onNavigate when a thread row is opened", async () => {
    setPreferencesMirrorStorageForTest(null);
    const listProps = props();
    renderSlot(registration, listProps, {
      sidebarThreads: {
        projects: PROJECTS,
        sections: SECTIONS,
        threads: THREADS,
      },
      rpc: {
        listPreferences: () => ({
          preferences: {
            ...defaultPreferences(),
            organizationMode: "chronological",
          },
        }),
      },
    });
    const link = await screen.findByRole("link", {
      name: "Open Personal thread in Personal",
    });
    link.click();
    await waitFor(() => expect(listProps.onNavigate).toHaveBeenCalledOnce());
  });
});
