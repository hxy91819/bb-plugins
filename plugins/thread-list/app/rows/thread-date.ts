import type { ChronologicalSort } from "../../shared/preferences.js";
import type { SidebarThread } from "../model/sidebar-thread.js";

export interface FormattedThreadDate {
  compact: string;
  full: string;
  iso: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function getThreadDateTimestamp(
  thread: Pick<SidebarThread, "createdAt" | "latestAttentionAt">,
  sort: ChronologicalSort,
): number | null {
  const timestamp =
    sort === "created"
      ? thread.createdAt
      : thread.latestAttentionAt > 0
        ? thread.latestAttentionAt
        : thread.createdAt;
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

export function formatThreadCompactDate(
  timestamp: number,
  now: Date,
): FormattedThreadDate {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  return {
    compact:
      year === now.getFullYear()
        ? `${month}-${day}`
        : `${year}-${month}-${day}`,
    full: `${year}-${month}-${day} ${hours}:${minutes}`,
    iso: date.toISOString(),
  };
}
