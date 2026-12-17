import {
  TODO_FORMAL_BUCKETS as FORMAL_BUCKETS,
  type TodoFormalBucket,
  type TodoSnapshot,
} from "./contract.js";
export type DropTarget = {
  bucket: TodoFormalBucket;
  listName: string;
  sectionName: string;
  beforeId: string | null;
};

export function sameDropGroup(
  target: DropTarget,
  bucket: string,
  listName: string,
  sectionName: string,
): boolean {
  return (
    target.bucket === bucket &&
    target.listName === listName &&
    target.sectionName === sectionName
  );
}

export function visibleTodoIds(
  snapshot: TodoSnapshot,
  listFilter: string | null,
  groupByList: boolean,
  collapsedSections: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  for (const bucket of FORMAL_BUCKETS) {
    const visible = snapshot.buckets[bucket].filter(
      (item) => listFilter === null || item.listName === listFilter,
    );
    if (visible.length === 0) continue;
    const grouped = listFilter !== null || groupByList;
    if (!grouped) {
      ids.push(...visible.map((item) => item.id));
      continue;
    }
    const showListHeaders = groupByList && listFilter === null;
    const listOrder = showListHeaders
      ? [...new Set(visible.map((item) => item.listName))]
      : [listFilter ?? ""];
    for (const listName of listOrder) {
      const inList = showListHeaders
        ? visible.filter((item) => item.listName === listName)
        : visible;
      for (const item of inList) {
        if (item.sectionName.length === 0) ids.push(item.id);
      }
      const sectionNames = [
        ...new Set(
          inList
            .map((item) => item.sectionName)
            .filter((name) => name.length > 0),
        ),
      ];
      for (const sectionName of sectionNames) {
        if (collapsedSections.has(`${listName}\0${sectionName}`)) continue;
        for (const item of inList) {
          if (item.sectionName === sectionName) ids.push(item.id);
        }
      }
    }
  }
  return ids;
}

export function readDropTarget(
  x: number,
  y: number,
  grouped: boolean,
): DropTarget | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  const row = hit.closest("[data-todo-row]");
  if (
    row instanceof HTMLElement &&
    row.dataset.todoId &&
    row.dataset.todoBucket
  ) {
    const bucket = row.dataset.todoBucket;
    if (bucket !== "focus" && bucket !== "later" && bucket !== "waiting")
      return null;
    const listName = row.dataset.todoList ?? "";
    const sectionName = row.dataset.todoSection ?? "";
    const rect = row.getBoundingClientRect();
    const after = rect.height > 0 && y >= rect.top + rect.height / 2;
    return {
      bucket,
      listName,
      sectionName,
      beforeId: after
        ? grouped
          ? nextRowInGroup(row)
          : nextVisibleInBucket(row)
        : row.dataset.todoId,
    };
  }
  const zone = hit.closest("[data-todo-drop-end]");
  if (!(zone instanceof HTMLElement) || !zone.dataset.todoBucket) return null;
  const bucket = zone.dataset.todoBucket;
  if (bucket !== "focus" && bucket !== "later" && bucket !== "waiting")
    return null;
  return {
    bucket,
    listName: zone.dataset.todoList ?? "",
    sectionName: zone.dataset.todoSection ?? "",
    beforeId: null,
  };
}

function nextVisibleInBucket(row: HTMLElement): string | null {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-todo-row]")];
  const index = rows.indexOf(row);
  const next = rows[index + 1];
  if (!next || next.dataset.todoBucket !== row.dataset.todoBucket) return null;
  return next.dataset.todoId ?? null;
}

function nextRowInGroup(row: HTMLElement): string | null {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-todo-row]")];
  const index = rows.indexOf(row);
  const bucket = row.dataset.todoBucket ?? "";
  const listName = row.dataset.todoList ?? "";
  const sectionName = row.dataset.todoSection ?? "";
  for (let cursor = index + 1; cursor < rows.length; cursor += 1) {
    const candidate = rows[cursor]!;
    if (
      (candidate.dataset.todoBucket ?? "") !== bucket ||
      (candidate.dataset.todoList ?? "") !== listName ||
      (candidate.dataset.todoSection ?? "") !== sectionName
    ) {
      return null;
    }
    return candidate.dataset.todoId ?? null;
  }
  return null;
}

export function resolveBeforeId(
  target: DropTarget,
  draggingIds: readonly string[],
  grouped: boolean,
): string | null {
  if (target.beforeId === null || !draggingIds.includes(target.beforeId))
    return target.beforeId;
  const rows = [...document.querySelectorAll<HTMLElement>("[data-todo-row]")];
  const index = rows.findIndex((row) => row.dataset.todoId === target.beforeId);
  for (let cursor = index + 1; cursor < rows.length; cursor += 1) {
    const candidate = rows[cursor]!;
    if (candidate.dataset.todoBucket !== target.bucket) return null;
    if (
      grouped &&
      ((candidate.dataset.todoList ?? "") !== target.listName ||
        (candidate.dataset.todoSection ?? "") !== target.sectionName)
    ) {
      return null;
    }
    const id = candidate.dataset.todoId;
    if (id && !draggingIds.includes(id)) return id;
  }
  return null;
}
