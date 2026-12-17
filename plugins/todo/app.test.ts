import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { rpcContract } from "./contract.js";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
});
const keys = [
  "window",
  "document",
  "HTMLElement",
  "MutationObserver",
  "navigator",
  "localStorage",
] as const;
const previous = keys.map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
for (const key of keys) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: dom.window[key],
  });
}

const { loadPluginApp, renderSlot } =
  await import("@get-bb/plugin-sdk/testing/app");
const { fireEvent, waitFor } = await import("@testing-library/react");

after(() => {
  dom.window.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

beforeEach(() => {
  dom.window.localStorage.clear();
});

test("the panel reuses external grouping preferences and edits titles", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const key = "bb-plugin-todo:view-state:v1";
  dom.window.localStorage.setItem(key, JSON.stringify({ groupByList: false }));
  const slot = renderSlot<
    { subPath: string },
    Pick<typeof rpcContract, "listSnapshot">
  >(
    app.navPanels[0],
    { subPath: "" },
    {
      experimental_rpcContract: { listSnapshot: rpcContract.listSnapshot },
      rpc: {
        listSnapshot: () => ({
          buckets: {
            focus: [
              {
                id: "T-7",
                seq: 7,
                title: "Plan",
                notes: "Keep",
                bucket: "focus",
                proposalReason: null,
                listName: "",
                sectionName: "",
                completedAt: null,
                deletedAt: null,
                sortOrder: 1,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
                threads: [],
                logs: [],
              },
            ],
            later: [],
            waiting: [],
            inbox: [],
          },
          done: [],
          suggestions: [],
          counts: {
            focus: 1,
            later: 0,
            waiting: 0,
            inbox: 0,
            open: 1,
            done: 0,
            suggestions: 0,
          },
          lists: [],
        }),
      },
    },
  );
  try {
    const group = await slot.findByTitle("Group by list");
    assert.equal(group.getAttribute("aria-pressed"), "false");
    fireEvent.click(group);
    assert.equal(
      (JSON.parse(dom.window.localStorage.getItem(key) ?? "null") as {
        groupByList?: boolean;
      })?.groupByList,
      true,
    );
    const title = slot.getByLabelText("New todo title");
    title.focus();
    fireEvent.change(title, { target: { value: "Draft" } });
    assert.equal(document.activeElement, title);
    assert.equal(slot.getByDisplayValue("Draft"), title);
  } finally {
    slot.unmount();
  }
});

test("inbox proposals can be marked done from the panel adjust controls", async () => {
  const app = await loadPluginApp(() => import("./app.js"));
  const completedCalls: Array<{ id: string; completed: boolean }> = [];
  const slot = renderSlot<
    { subPath: string },
    Pick<typeof rpcContract, "listSnapshot" | "setCompleted">
  >(
    app.navPanels[0],
    { subPath: "" },
    {
      experimental_rpcContract: {
        listSnapshot: rpcContract.listSnapshot,
        setCompleted: rpcContract.setCompleted,
      },
      rpc: {
        listSnapshot: () => ({
          buckets: {
            focus: [],
            later: [],
            waiting: [],
            inbox: [
              {
                id: "T-9",
                seq: 9,
                title: "Already finished proposal",
                notes: "",
                bucket: "inbox",
                proposalReason: "Looks completed in latest session",
                listName: "",
                sectionName: "",
                completedAt: null,
                deletedAt: null,
                sortOrder: 0,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
                threads: [],
                logs: [],
              },
            ],
          },
          done: [],
          suggestions: [],
          counts: {
            focus: 0,
            later: 0,
            waiting: 0,
            inbox: 1,
            open: 0,
            done: 0,
            suggestions: 0,
          },
          lists: [],
        }),
        setCompleted: (input) => {
          completedCalls.push({ id: input.id, completed: input.completed });
          return {
            id: input.id,
            seq: 9,
            title: "Already finished proposal",
            notes: "",
            bucket: "inbox",
            proposalReason: "Looks completed in latest session",
            listName: "",
            sectionName: "",
            completedAt: "2026-01-02",
            deletedAt: null,
            sortOrder: 0,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-02",
            threads: [],
            logs: [],
          };
        },
      },
    },
  );
  try {
    fireEvent.click(await slot.findByRole("button", { name: "Adjust" }));
    fireEvent.click(await slot.findByRole("button", { name: "Mark done" }));
    await waitFor(() => {
      assert.deepEqual(completedCalls, [{ id: "T-9", completed: true }]);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    slot.unmount();
  }
});
