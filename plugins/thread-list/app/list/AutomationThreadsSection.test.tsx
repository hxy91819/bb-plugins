// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import {
  loadPluginApp,
  renderSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import { makePluginProject, makeSidebarThread } from "../model/fixtures.js";
import {
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
} from "../preferences/preferences-sync.js";
import {
  defaultPreferences,
  type PreferenceValues,
} from "../../shared/preferences.js";

const app = await loadPluginApp(() => import("../../app"));
const registration = app.threadLists[0];
if (!registration) throw new Error("thread-list slot not registered");

const PROJECTS = [
  makePluginProject({ id: "proj_app", name: "App" }),
  makePluginProject({ id: "proj_web", name: "Web" }),
];

const mountedSlots: Array<ReturnType<typeof renderSlot>> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const mounted of mountedSlots.splice(0)) mounted.lifecycle.unmount();
  cleanup();
  resetPreferencesSyncForTest();
});

function renderList(
  preferences: Partial<PreferenceValues> = {},
  options: RenderSlotOptions = {},
  activeThreadId: string | null = null,
) {
  const values: PreferenceValues = { ...defaultPreferences(), ...preferences };
  const props: PluginThreadListProps = {
    activeProjectId: null,
    activeThreadId,
    searchQuery: "",
    isCompactViewport: false,
    onNavigate: vi.fn(),
  };
  const mounted = renderSlot(registration, props, {
    ...options,
    sdk: {
      ...options.sdk,
      threads: {
        list: async () => [],
        ...options.sdk?.threads,
      },
    },
    rpc: {
      listPreferences: () => ({ preferences: values }),
      setPreference: (input: unknown) => input,
      ...options.rpc,
    },
  });
  mountedSlots.push(mounted);
  return { mounted, props };
}

function rowDate(container: HTMLElement, threadId: string): HTMLElement | null {
  const link = container.querySelector<HTMLAnchorElement>(
    `[data-sidebar-thread-id="${threadId}"]`,
  );
  const row = link?.closest<HTMLElement>("[data-sidebar-rename-row]");
  return row?.querySelector<HTMLElement>("[data-sidebar-thread-date]") ?? null;
}

describe("AutomationThreadsSection dates", () => {
  it("shows compact dates with full-timestamp tooltips on automation rows and nested children, not on regular rows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 14, 10, 0, 0));
    setPreferencesMirrorStorageForTest(null);

    const sameYear = new Date(2026, 9, 10, 13, 1, 0).getTime();
    const sameYearCreated = new Date(2026, 9, 9, 8, 5, 0).getTime();
    const priorYear = new Date(2025, 11, 30, 9, 45, 0).getTime();
    const childTime = new Date(2026, 9, 10, 14, 20, 0).getTime();
    const fallbackCreated = new Date(2026, 8, 2, 7, 3, 0).getTime();

    const { props } = renderList(
      { chronologicalSort: "updated" },
      {
        sidebarThreads: {
          projects: PROJECTS,
          threads: [
            makeSidebarThread({
              id: "thr_regular",
              projectId: "proj_app",
              title: "Regular thread",
              createdAt: sameYearCreated,
              latestAttentionAt: sameYear,
            }),
            makeSidebarThread({
              id: "thr_auto_same_year",
              projectId: "proj_app",
              title: "[auto] Daily sync",
              originPluginId: "automations",
              createdAt: sameYearCreated,
              latestAttentionAt: sameYear,
            }),
            makeSidebarThread({
              id: "thr_auto_child",
              projectId: "proj_web",
              title: "Child task",
              parentThreadId: "thr_auto_same_year",
              createdAt: childTime,
              latestAttentionAt: childTime,
            }),
            makeSidebarThread({
              id: "thr_auto_prior_year",
              projectId: "proj_web",
              title: "[auto] Year-end cleanup",
              originPluginId: "automations",
              createdAt: priorYear,
              latestAttentionAt: priorYear,
            }),
            makeSidebarThread({
              id: "thr_auto_fallback",
              projectId: "proj_app",
              title: "[auto] Fresh run",
              originPluginId: "automations",
              createdAt: fallbackCreated,
              latestAttentionAt: 0,
            }),
          ],
        },
      },
    );

    const heading = await screen.findByTitle("Automations");
    const section = heading.closest<HTMLElement>("[data-sidebar-sticky-group]")!;
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Expand Automations section",
      }),
    );

    expect(rowDate(document.body, "thr_regular")).toBeNull();

    const sameYearDate = rowDate(section, "thr_auto_same_year");
    expect(sameYearDate?.tagName).toBe("TIME");
    expect(sameYearDate?.textContent).toBe("10-10");
    expect(sameYearDate?.getAttribute("title")).toBe("2026-10-10 13:01");
    expect(sameYearDate?.getAttribute("datetime")).toBe(
      new Date(sameYear).toISOString(),
    );

    const childDate = rowDate(section, "thr_auto_child");
    expect(childDate?.textContent).toBe("10-10");
    expect(childDate?.getAttribute("title")).toBe("2026-10-10 14:20");

    const priorYearDate = rowDate(section, "thr_auto_prior_year");
    expect(priorYearDate?.textContent).toBe("2025-12-30");
    expect(priorYearDate?.getAttribute("title")).toBe("2025-12-30 09:45");

    const fallbackDate = rowDate(section, "thr_auto_fallback");
    expect(fallbackDate?.textContent).toBe("09-02");
    expect(fallbackDate?.getAttribute("title")).toBe("2026-09-02 07:03");

    fireEvent.click(sameYearDate!);
    expect(props.onNavigate).toHaveBeenCalledTimes(1);
  });

  it("uses createdAt when sorting by Created at and refreshes across a year change", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
    setPreferencesMirrorStorageForTest(null);

    const created = new Date(2026, 9, 1, 6, 30, 0).getTime();
    const updated = new Date(2026, 11, 14, 18, 45, 0).getTime();

    renderList(
      { chronologicalSort: "created" },
      {
        sidebarThreads: {
          projects: PROJECTS,
          threads: [
            makeSidebarThread({
              id: "thr_auto_created",
              projectId: "proj_app",
              title: "[auto] Audit",
              originPluginId: "automations",
              createdAt: created,
              latestAttentionAt: updated,
            }),
          ],
        },
      },
    );

    const heading = await screen.findByTitle("Automations");
    const section = heading.closest<HTMLElement>("[data-sidebar-sticky-group]")!;
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Expand Automations section",
      }),
    );

    const dateEl = rowDate(section, "thr_auto_created");
    expect(dateEl?.textContent).toBe("10-01");
    expect(dateEl?.getAttribute("title")).toBe("2026-10-01 06:30");

    await act(async () => {
      vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 1));
      window.dispatchEvent(new Event("focus"));
    });

    expect(rowDate(section, "thr_auto_created")?.textContent).toBe(
      "2026-10-01",
    );
  });
});
