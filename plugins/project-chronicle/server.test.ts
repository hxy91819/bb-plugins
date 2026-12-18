import { describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import projectChroniclePlugin from "./server";
import type {
  ProjectChronicleDocument,
  ThreadBacklink,
} from "./shared/contract";
import { buildEmptyProjectHtml } from "./shared/doc-html";

describe("bb-plugin-project-chronicle server", () => {
  it("builds an empty document with no unlinked boilerplate paragraphs", () => {
    const html = buildEmptyProjectHtml("Personal");
    expect(html).toBe("<h1>Personal</h1><h2>核心功能</h2><p></p>");
  });

  it("initializes cleanly without silently injecting threads and only syncs on explicit syncThreadsIntoDocument", async () => {
    let threads = [
      makeThreadResponse({
        id: "thr_2",
        projectId: "proj_alpha",
        title: "feat(i18n): add zh-CN and zh-TW translations",
        createdAt: 2_000,
        updatedAt: 2_000,
      }),
      makeThreadResponse({
        id: "thr_1",
        projectId: "proj_alpha",
        title: "Initialize SQLite schema and workspace setup",
        createdAt: 1_000,
        updatedAt: 1_000,
      }),
    ];

    const host = createFakePluginHost({
      pluginId: "project-chronicle",
      sdk: {
        projects: {
          list: vi.fn(async () => [
            {
              id: "proj_alpha",
              name: "Alpha Studio",
            },
          ]),
        },
        threads: {
          list: vi.fn(async (args?: { archived?: boolean }) =>
            args?.archived ? [] : threads,
          ),
        },
        threadSections: {
          list: vi.fn(async () => []),
        },
      },
    });

    projectChroniclePlugin(host.bb);

    const initialDoc = (await host.harness.callRpc("getProjectDocument", {
      projectId: "proj_alpha",
    })) as ProjectChronicleDocument;
    expect(initialDoc.contentHtml).toBe(
      "<h1>Alpha Studio</h1><h2>核心功能</h2><p></p>",
    );

    const firstSync = (await host.harness.callRpc("syncThreadsIntoDocument", {
      projectId: "proj_alpha",
    })) as { document: ProjectChronicleDocument; addedCount: number };

    expect(firstSync.addedCount).toBe(2);
    expect(firstSync.document.contentHtml).toContain(
      "<h2>基础架构与工程配置</h2>",
    );
    expect(firstSync.document.contentHtml).toContain("<h2>多语言与本地化</h2>");
    expect(
      firstSync.document.contentHtml.indexOf('data-session-id="thr_1"'),
    ).toBeLessThan(
      firstSync.document.contentHtml.indexOf('data-session-id="thr_2"'),
    );

    const editedHtml = `${firstSync.document.contentHtml}<p>用户手写的架构补充笔记。</p>`;
    await host.harness.callRpc("saveProjectDocument", {
      projectId: "proj_alpha",
      contentHtml: editedHtml,
    });

    threads = [
      ...threads,
      makeThreadResponse({
        id: "thr_3",
        projectId: "proj_alpha",
        title: "feat(i18n): add locale switcher in settings",
        createdAt: 3_000,
        updatedAt: 3_000,
      }),
    ];

    const synced = (await host.harness.callRpc("syncThreadsIntoDocument", {
      projectId: "proj_alpha",
    })) as { document: ProjectChronicleDocument; addedCount: number };

    expect(synced.addedCount).toBe(1);
    expect(synced.document.contentHtml).toContain("用户手写的架构补充笔记。");
    expect(synced.document.contentHtml).toContain('data-session-id="thr_3"');

    const backlinkRes = (await host.harness.callRpc("getThreadBacklink", {
      threadId: "thr_3",
    })) as { backlink: ThreadBacklink | null };
    expect(backlinkRes.backlink).toMatchObject({
      projectId: "proj_alpha",
      headingTitle: "多语言与本地化",
      sessionId: "thr_3",
    });
  });

  it("re-links handoff threads in place without injecting Continue from @thread text or new headings", async () => {
    const spawn = vi.fn(async () =>
      makeThreadResponse({
        id: "thr_orig",
        projectId: "proj_personal",
        title: "1、UI优化一下",
        originPluginId: "project-chronicle",
        createdAt: 5_000,
        updatedAt: 5_000,
      }),
    );

    const host = createFakePluginHost({
      pluginId: "project-chronicle",
      sdk: {
        projects: {
          list: vi.fn(async () => [
            {
              id: "proj_personal",
              name: "Personal",
            },
          ]),
        },
        threads: {
          list: vi.fn(async () => []),
          spawn,
        },
        threadSections: {
          list: vi.fn(async () => []),
        },
      },
    });

    projectChroniclePlugin(host.bb);

    await host.harness.callRpc("getProjectDocument", {
      projectId: "proj_personal",
    });

    const multiLinePrompt = "1、UI优化一下\n保留极简风格";
    const result = (await host.harness.callRpc("spawnSessionForSentence", {
      projectId: "proj_personal",
      prompt: multiLinePrompt,
      headingTitle: "顶层设计",
    })) as {
      threadId: string | null;
      createdAt: number;
      spawnError: string | null;
    };

    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_personal",
        title: "1、UI优化一下",
        prompt: multiLinePrompt,
        environment: { type: "project-default" },
      }),
    );
    expect(result.threadId).toBe("thr_orig");

    await host.harness.callRpc("saveProjectDocument", {
      projectId: "proj_personal",
      contentHtml:
        '<h1>Personal</h1><h2>顶层设计</h2><p><span data-session-link="true" data-session-id="thr_orig" data-session-created-at="5000">1、UI优化一下</span></p>',
    });

    await host.harness.emitThreadEvent("thread.created", {
      thread: makeThreadResponse({
        id: "thr_handoff",
        projectId: "proj_personal",
        title: null,
        titleFallback: "Continue from @thread:thr_orig",
        originPluginId: null,
        createdAt: 6_000,
        updatedAt: 6_000,
      }),
    });

    const afterHandoff = (await host.harness.callRpc("getProjectDocument", {
      projectId: "proj_personal",
    })) as ProjectChronicleDocument;

    expect(afterHandoff.contentHtml).toContain('data-session-id="thr_handoff"');
    expect(afterHandoff.contentHtml).toContain("1、UI优化一下");
    expect(afterHandoff.contentHtml).not.toContain(
      'data-session-id="thr_orig"',
    );
    expect(afterHandoff.contentHtml).not.toContain("Continue from @thread");
    expect(afterHandoff.contentHtml).not.toContain("核心功能演进");

    const backlink = (await host.harness.callRpc("getThreadBacklink", {
      threadId: "thr_handoff",
    })) as { backlink: ThreadBacklink | null };
    expect(backlink.backlink).toMatchObject({
      projectId: "proj_personal",
      headingTitle: "顶层设计",
      sessionId: "thr_handoff",
      sentence: "1、UI优化一下",
    });
  });
});
