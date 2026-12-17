const VIEW_STATE_STORAGE_KEY = "bb-plugin-todo:view-state:v1";

type TodoViewState = {
  listFilter: string | null;
  groupByList: boolean;
  collapsedSections: string[];
  showDone: boolean;
};

const DEFAULT_VIEW_STATE: TodoViewState = {
  listFilter: null,
  groupByList: true,
  collapsedSections: [],
  showDone: false,
};

function viewStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readViewState(): TodoViewState {
  const store = viewStorage();
  if (store === null) return DEFAULT_VIEW_STATE;
  try {
    const raw = store.getItem(VIEW_STATE_STORAGE_KEY);
    if (raw === null) return DEFAULT_VIEW_STATE;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null)
      return DEFAULT_VIEW_STATE;
    const record = parsed as Record<string, unknown>;
    return {
      listFilter:
        record.listFilter === null || typeof record.listFilter === "string"
          ? record.listFilter
          : DEFAULT_VIEW_STATE.listFilter,
      groupByList:
        typeof record.groupByList === "boolean"
          ? record.groupByList
          : DEFAULT_VIEW_STATE.groupByList,
      collapsedSections: Array.isArray(record.collapsedSections)
        ? record.collapsedSections.filter(
            (value): value is string => typeof value === "string",
          )
        : [],
      showDone:
        typeof record.showDone === "boolean"
          ? record.showDone
          : DEFAULT_VIEW_STATE.showDone,
    };
  } catch {
    return DEFAULT_VIEW_STATE;
  }
}

export function writeViewState(state: TodoViewState): void {
  const store = viewStorage();
  if (store === null) return;
  try {
    store.setItem(VIEW_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}
