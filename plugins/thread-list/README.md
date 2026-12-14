# Thread list extras

The sidebar shows a child-thread icon on a collapsed parent when only its descendants are working. Parent unread replies take precedence over that icon. They appear in the trailing status position as the host unread dot when idle or a rotating ring with a stationary envelope while work is running. Error, input, draft and plugin status priorities remain in effect.

Unread side chats also contribute to their source thread's status, including a side chat owned by a child thread. A collapsed row includes side-chat unread from the descendants listed in that row; expanded rows show each owner's status separately. Reading a source thread does not read its side chats. Archived rows do not show side-chat unread.

Open **Side chats** from the thread's panel launcher to browse its existing side chats. An unread mark identifies each unread chat; choose it to view it with BB's `ThreadChat`. Opening this list alone does not read any chat. The original **Start side chat** action remains available for creating a chat.

Side-chat state comes from the public SDK `threads.list` with `includeHidden`, `originKind: "fork"`, `originPluginId: "side-chat"`, and `archived: false`. All pages are loaded. The plugin reuses unchanged side-chat results to avoid refreshing rows. It polls every three seconds while the document is visible and on focus, retains its previous snapshot on failure, accepts results only from the most recently started refresh across sidebar and panel, and cancels requests when its UI unmounts. `ThreadChat` owns read tracking; the list plugin never writes read markers. For inspection outside the UI, use `bb thread list --include-hidden --json`, or `sdk.threads.list` with the filters above, and compare `lastReadAt ?? 0` with `latestAttentionAt`.

Automation threads and their descendants appear in a collapsed **Automations** section at the top of the sidebar list, separate from all main list groups. It uses the same section header and thread rows as the rest of the list, shows a compact date (`MM-DD` in the current year, `YYYY-MM-DD` for other years, with the full date and time on hover) beside the project badge following the active sort field, shows the standard unread and running indicator while collapsed, and is hidden when there are no automation threads. The sidebar's Active and Archived filters apply to this group too. Automations that continue a regular thread leave it in the main list. To mix the two lists again, turn off **Organize → Groups → Separate automation threads**.

## Loading older threads

On BB 0.52, enable **Settings → Experiments → Sidebar pagination** (`bb settings experiment sidebarPagination true`). Use **Show more** at the bottom of the Custom list to request another page. A failed request keeps the existing rows and offers **Retry loading**. Automations and their status indicators cover loaded pages. BB controls page size and merges results. Older versions keep the full list.

Pagination follows BB's active-only Custom view with updated or default ordering, no ascending sort, no environment grouping and no unread grouping. Other views retain their existing loading behavior. Archived threads have their own paging control.

## Activity indicators

Open **Settings → Thread list extras → This device → Reduce motion** to keep running icons and working text still. The switch takes effect immediately and defaults to on with a coarse primary pointer, off otherwise. BB saves the choice in the current browser or app for this server and shares it with other tabs on the same origin. It does not change the system setting or other devices.

Turning the switch off restores activity animations unless the system requests reduced motion. Hidden sidebar panels stay still in either mode. Status updates, unread markers and navigation keep their usual behavior.

The `thread-activity-motion` content script installs one removable stylesheet. It covers the legacy `animate-*` cues and BB 0.52's `bb-motion-*` classes introduced in [#9223](https://github.com/get-bb/bb/pull/9223). BB owns offscreen detection. After an upgrade, check a running thread with the sidebar open and closed. Verify both switch positions with system reduced motion off, then verify that system reduced motion still suppresses the effects. If BB changes these markers, update the selectors in `app/preferences/activity-motion.tsx`. Once BB handles these cases itself, the registration can be removed.

Layout preferences and their CLI commands are documented in [the plugin skill](skills/thread-list/SKILL.md).
