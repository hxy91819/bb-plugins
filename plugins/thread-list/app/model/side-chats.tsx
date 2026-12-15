import { useEffect, useState } from "react";
import { atom, useAtomValue, useStore } from "jotai";
import {
  ThreadChat,
  useSdk,
  type PluginBrowserBbSdk,
  type PluginThreadPanelProps,
} from "@get-bb/plugin-sdk/app";

type SideChat = Pick<
  Awaited<ReturnType<PluginBrowserBbSdk["threads"]["list"]>>[number],
  | "id"
  | "sourceThreadId"
  | "title"
  | "titleFallback"
  | "lastReadAt"
  | "latestAttentionAt"
>;

export const sideChatsAtom = atom<readonly SideChat[]>([]);

function sameSideChats(
  previous: readonly SideChat[],
  next: readonly SideChat[],
) {
  return (
    previous.length === next.length &&
    previous.every((chat, index) => {
      const other = next[index];
      return (
        other !== undefined &&
        chat.id === other.id &&
        chat.sourceThreadId === other.sourceThreadId &&
        chat.title === other.title &&
        chat.titleFallback === other.titleFallback &&
        chat.lastReadAt === other.lastReadAt &&
        chat.latestAttentionAt === other.latestAttentionAt
      );
    })
  );
}

type Store = ReturnType<typeof useStore>;
const polling = new WeakMap<Store, { consumers: number; stop: () => void }>();

export function isSideChatUnread(
  chat: Pick<SideChat, "lastReadAt" | "latestAttentionAt">,
): boolean {
  return (chat.lastReadAt ?? 0) < chat.latestAttentionAt;
}

export function useSideChatsSync(): void {
  const sdk = useSdk();
  const store = useStore();
  useEffect(() => {
    let session = polling.get(store);
    if (!session) {
      session = { consumers: 0, stop: startPolling(sdk, store) };
      polling.set(store, session);
    }
    session.consumers++;
    return () => {
      if (--session.consumers === 0) {
        polling.delete(store);
        session.stop();
      }
    };
  }, [sdk, store]);
}

function startPolling(sdk: PluginBrowserBbSdk, store: Store) {
  const controller = new AbortController();
  let loading = false;
  const refresh = async () => {
    if (loading || document.visibilityState === "hidden") return;
    loading = true;
    try {
      const chats: SideChat[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await sdk.threads.list({
          archived: false,
          includeHidden: true,
          originKind: "fork",
          originPluginId: "side-chat",
          limit: 100,
          offset,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        chats.push(
          ...page.filter(
            (chat) =>
              chat.visibility === "hidden" &&
              chat.sourceThreadId !== null &&
              chat.archivedAt === null &&
              chat.deletedAt === null,
          ),
        );
        if (page.length < 100) break;
      }
      store.set(sideChatsAtom, (previous) =>
        sameSideChats(previous, chats) ? previous : chats,
      );
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("Loading side chats failed", error);
    } finally {
      loading = false;
    }
  };
  void refresh();
  const pollInterval = 3000;
  const timer = window.setInterval(() => void refresh(), pollInterval);
  let resumeEvent: { type: string; time: number } | null = null;
  const onBlur = () => {
    resumeEvent = null;
  };
  const onResume = (event: Event) => {
    if (document.visibilityState === "hidden") {
      resumeEvent = null;
      return;
    }
    const time = performance.now();
    if (
      resumeEvent &&
      resumeEvent.type !== event.type &&
      time - resumeEvent.time < pollInterval
    ) {
      resumeEvent = null;
      return;
    }
    resumeEvent = { type: event.type, time };
    void refresh();
  };
  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onResume);
  document.addEventListener("visibilitychange", onResume);
  return () => {
    controller.abort();
    window.clearInterval(timer);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onResume);
    document.removeEventListener("visibilitychange", onResume);
  };
}

export function SideChatsSync() {
  useSideChatsSync();
  return null;
}

export function useUnreadSideChats(
  threadId: string,
  collapsedThreadIds: readonly string[],
): boolean {
  const chats = useAtomValue(sideChatsAtom);
  return chats.some(
    (chat) =>
      chat.sourceThreadId !== null &&
      (chat.sourceThreadId === threadId ||
        collapsedThreadIds.includes(chat.sourceThreadId)) &&
      isSideChatUnread(chat),
  );
}

export function SideChatsPanel({ threadId }: PluginThreadPanelProps) {
  useSideChatsSync();
  const chats = useAtomValue(sideChatsAtom).filter(
    (chat) => chat.sourceThreadId === threadId,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = chats.find((chat) => chat.id === selectedId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-1 overflow-auto border-b p-2 max-h-40">
        {chats.length === 0 && (
          <span className="text-sm text-muted-foreground">暂无 side chat</span>
        )}
        {chats.map((chat) => (
          <button
            key={chat.id}
            type="button"
            aria-pressed={chat.id === selectedId}
            onClick={() => setSelectedId(chat.id)}
            className="flex items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-surface-hover aria-pressed:bg-surface-hover"
          >
            {isSideChatUnread(chat) && (
              <span
                role="img"
                aria-label="Unread side chat"
                className="size-1.5 shrink-0 rounded-full bg-current"
              />
            )}
            <span className="truncate">
              {chat.title ?? chat.titleFallback ?? "Side chat"}
            </span>
          </button>
        ))}
      </div>
      {selected && (
        <ThreadChat
          key={selected.id}
          threadId={selected.id}
          variant="compact"
          layout="contained"
          permissionPolicy="editable"
          className="min-h-0 flex-1"
        />
      )}
    </div>
  );
}
