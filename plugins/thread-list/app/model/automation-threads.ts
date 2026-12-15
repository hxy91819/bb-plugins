import { useEffect, useMemo, useState } from "react";
import { useSdk, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { getErrorCode } from "../ui/mutation-errors.js";

type ThreadAncestry = Pick<
  PluginSidebarThread,
  "id" | "originPluginId" | "parentThreadId"
>;
type ParentLookup = ReadonlyMap<string, ThreadAncestry | null>;
type Classification = "automation" | "regular" | "pending";

const EMPTY_THREADS: readonly PluginSidebarThread[] = [];
const PARENT_LOOKUP_TIMEOUT_MS = 6_000;
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

function parentLookupSignal(request: AbortSignal) {
  const timeout = AbortSignal.timeout(PARENT_LOOKUP_TIMEOUT_MS);
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([request, timeout]), dispose: undefined };
  }
  const attempt = new AbortController();
  const cancel = () => attempt.abort(request.reason);
  const expire = () => attempt.abort(timeout.reason);
  const dispose = () => {
    attempt.signal.removeEventListener("abort", dispose);
    request.removeEventListener("abort", cancel);
    timeout.removeEventListener("abort", expire);
  };
  attempt.signal.addEventListener("abort", dispose, { once: true });
  request.addEventListener("abort", cancel);
  timeout.addEventListener("abort", expire);
  return { signal: attempt.signal, dispose };
}

export function useAutomationThreadPartition(
  threads: readonly PluginSidebarThread[],
  enabled: boolean,
) {
  const sdk = useSdk();
  const [parents, setParents] = useState<ParentLookup>(() => new Map());
  const partition = useMemo(
    () =>
      enabled
        ? partitionThreads(threads, parents)
        : {
            regular: threads,
            automation: EMPTY_THREADS,
            missingParents: [],
            checkingAncestry: false,
          },
    [enabled, parents, threads],
  );
  const missingParentKey = JSON.stringify(partition.missingParents);
  useEffect(() => {
    const missingIds: string[] = JSON.parse(missingParentKey);
    if (missingIds.length === 0) return;
    const request = new AbortController();
    let timer: number | undefined;
    let retryDelay = INITIAL_RETRY_MS;
    const lookup = async () => {
      const { signal, dispose } = parentLookupSignal(request.signal);
      const results = await Promise.all(
        missingIds.map(async (id) => {
          try {
            const { originPluginId, parentThreadId } = await sdk.threads.get({
              threadId: id,
              signal,
            });
            return [id, { id, originPluginId, parentThreadId }] as const;
          } catch (error) {
            return getErrorCode(error) === "thread_not_found"
              ? ([id, null] as const)
              : null;
          }
        }),
      ).finally(dispose);
      if (request.signal.aborted) return;
      const resolved = results.filter((entry) => entry !== null);
      if (resolved.length > 0) {
        setParents((previous) => new Map([...previous, ...resolved]));
      } else {
        timer = window.setTimeout(() => void lookup(), retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
      }
    };
    void lookup();
    return () => {
      request.abort();
      window.clearTimeout(timer);
    };
  }, [missingParentKey, sdk]);
  return partition;
}

function partitionThreads(
  threads: readonly PluginSidebarThread[],
  parents: ParentLookup,
) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const classifications = new Map<string, Classification>();
  const missingParents = new Set<string>();
  const regular: PluginSidebarThread[] = [];
  const automation: PluginSidebarThread[] = [];
  let checkingAncestry = false;

  for (const thread of threads) {
    const visited = new Set<string>();
    let result: Classification = "regular";
    let id: string | null = thread.id;
    while (id !== null && !visited.has(id)) {
      const cached = classifications.get(id);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      visited.add(id);
      const ancestor: ThreadAncestry | null | undefined =
        byId.get(id) ?? parents.get(id);
      if (ancestor === undefined) {
        missingParents.add(id);
        result = "pending";
        break;
      }
      if (ancestor === null) break;
      if (ancestor.originPluginId === "automations") {
        result = "automation";
        break;
      }
      id = ancestor.parentThreadId;
    }
    for (const visitedId of visited) classifications.set(visitedId, result);

    if (result === "regular") regular.push(thread);
    if (result === "automation" && !thread.isHidden) automation.push(thread);
    if (result === "pending" && !thread.isHidden) checkingAncestry = true;
  }

  automation.sort(
    (a, b) =>
      b.latestAttentionAt - a.latestAttentionAt || b.createdAt - a.createdAt,
  );
  return {
    regular: regular.length === threads.length ? threads : regular,
    automation,
    missingParents: [...missingParents].sort(),
    checkingAncestry,
  };
}
