// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type {
  PluginNavPanelProps,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import {
  chronicleRpcContract,
  type ProjectChronicleDocument,
} from "./shared/contract";

const app = await loadPluginApp(() => import("./app"));

function makeSidebarThread(
  overrides: Partial<PluginSidebarThread> & {
    id: string;
    projectId: string;
    displayTitle: string;
  },
): PluginSidebarThread {
  return {
    title: overrides.displayTitle,
    titleFallback: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/${overrides.projectId}/threads/${overrides.id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    lastReadAt: 1_000,
    latestAttentionAt: 1_000,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("bb-plugin-project-chronicle free-editing rich-text doc", () => {
  it("folds H2 modules, turns all unlinked plain text into one new session on Cmd+Enter, and opens native ThreadChat on the right", async () => {
    const initialHtml = [
      "<h1>Personal</h1>",
      "<h2>历史记录</h2>",
      '<p><span data-session-link="true" data-session-id="thr_old" data-session-created-at="1000">已完成的历史功能。</span></p>',
      "<h2>新需求草稿</h2>",
      "<p>第一行纯文本需求</p>",
      "<p>第二行补充约束</p>",
    ].join("");

    let currentDoc: ProjectChronicleDocument = {
      projectId: "proj_personal",
      contentHtml: initialHtml,
      collapsedHeadingKeys: ["历史记录"],
      version: 1,
      updatedAt: 1_000,
    };

    const spawnCalls: Array<{
      projectId: string;
      prompt: string;
      headingTitle?: string;
    }> = [];
    const savedHtmls: string[] = [];

    const panel = app.navPanels[0]!;
    const slot = renderSlot<PluginNavPanelProps, typeof chronicleRpcContract>(
      panel,
      { subPath: "proj_personal" },
      {
        experimental_rpcContract: chronicleRpcContract,
        sidebarThreads: {
          status: "ready",
          projects: [
            {
              id: "proj_personal",
              name: "Personal",
              isPersonal: true,
              href: "/projects/proj_personal",
              settingsHref: "/settings/projects/proj_personal",
            },
          ],
          threads: [
            makeSidebarThread({
              id: "thr_old",
              projectId: "proj_personal",
              displayTitle: "已完成的历史功能",
            }),
          ],
        },
        rpc: {
          getProjectDocument: () => currentDoc,
          saveProjectDocument: ({ contentHtml }) => {
            savedHtmls.push(contentHtml);
            currentDoc = {
              ...currentDoc,
              contentHtml,
              version: currentDoc.version + 1,
            };
            return currentDoc;
          },
          setCollapsedHeadings: ({ collapsedHeadingKeys }) => {
            currentDoc = {
              ...currentDoc,
              collapsedHeadingKeys,
            };
            return { collapsedHeadingKeys };
          },
          spawnSessionForSentence: (args) => {
            spawnCalls.push(args);
            return {
              threadId: "thr_new_1",
              createdAt: 5_000,
              spawnError: null,
            };
          },
          syncThreadsIntoDocument: () => ({
            document: currentDoc,
            addedCount: 0,
          }),
          getThreadBacklink: () => ({ backlink: null }),
        },
      },
    );

    const surface = await slot.findByTestId("chronicle-rich-editor-surface");
    const editable = surface.querySelector('[contenteditable="true"]');
    expect(editable).toBeTruthy();

    const expandHistory = slot.getByRole("button", {
      name: "展开模块 历史记录",
    });
    expect(expandHistory.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expandHistory);

    await waitFor(() => {
      expect(
        slot.getByRole("button", { name: "折叠模块 历史记录" }),
      ).toBeTruthy();
    });

    const runButton = slot.getByTestId("chronicle-toolbar-run-ai");
    expect(runButton.textContent).toContain("2 段");

    fireEvent.keyDown(editable as HTMLElement, {
      key: "Enter",
      code: "Enter",
    });
    expect(spawnCalls).toHaveLength(0);

    fireEvent.keyDown(editable as HTMLElement, {
      key: "Enter",
      code: "Enter",
      metaKey: true,
    });

    await waitFor(() => {
      expect(spawnCalls).toHaveLength(1);
    });

    expect(spawnCalls[0]).toEqual({
      projectId: "proj_personal",
      prompt: "第一行纯文本需求\n第二行补充约束",
      headingTitle: "新需求草稿",
    });

    await waitFor(() => {
      expect(slot.getByTestId("chronicle-session-drawer")).toBeTruthy();
      expect(slot.getByText("ThreadChat stub (thr_new_1)")).toBeTruthy();
    });

    await waitFor(() => {
      expect(slot.getAllByTestId("chronicle-live-pill")).toHaveLength(1);
      expect(savedHtmls.at(-1)).toContain('data-session-id="thr_new_1"');
    });

    fireEvent.keyDown(editable as HTMLElement, {
      key: "Enter",
      code: "Enter",
      metaKey: true,
    });
    expect(spawnCalls).toHaveLength(1);

    const oldChip = slot.getByRole("button", {
      name: /追踪对话：已完成的历史功能/,
    });
    fireEvent.click(oldChip);

    await waitFor(() => {
      expect(slot.getByText("ThreadChat stub (thr_old)")).toBeTruthy();
    });
  });
});
