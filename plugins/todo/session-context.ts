import {
  TODO_START_RELATED_LIMIT,
  type TodoItem,
  type TodoThreadLink,
} from "./contract.js";
const START_PROMPT_LIMIT = 3_000;
const START_NOTES_LIMIT = 800;
const START_OUTPUT_LIMIT = 400;

type PromptThread = {
  threadId: string;
  outputTail: string | null;
};

function isRunningThread(status: string | null | undefined): boolean {
  return status === "active" || status === "starting";
}

function clipTail(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  if (max <= 1) return "…";
  return `…${trimmed.slice(-(max - 1))}`;
}

export function summarizeThreadOutput(output: string | null): string | null {
  if (output === null) return null;
  const compact = output.replace(/\s+/g, " ").trim();
  if (compact.length === 0) return null;
  return clipTail(compact, START_OUTPUT_LIMIT);
}

export function selectPromptThreads(
  threads: TodoThreadLink[],
): TodoThreadLink[] {
  return [...threads]
    .sort((left, right) => {
      const activity =
        Number(isRunningThread(right.threadStatus)) -
        Number(isRunningThread(left.threadStatus));
      if (activity !== 0) return activity;
      const recent = right.linkedAt.localeCompare(left.linkedAt);
      if (recent !== 0) return recent;
      return left.threadId.localeCompare(right.threadId);
    })
    .slice(0, TODO_START_RELATED_LIMIT);
}

export function recommendStartEnvironment(threads: TodoThreadLink[]): {
  projectId: string | null;
  environmentId: string | null;
} {
  const chosen = [...threads]
    .filter((thread) => Boolean(thread.projectId))
    .sort((left, right) => {
      const recent = right.linkedAt.localeCompare(left.linkedAt);
      if (recent !== 0) return recent;
      return left.threadId.localeCompare(right.threadId);
    })[0];
  return {
    projectId: chosen?.projectId ?? null,
    environmentId: chosen?.environmentId ?? null,
  };
}

function buildStartInstruction(itemId: string, hasThreads: boolean): string {
  if (!hasThreads) {
    return `First run \`bb todo link ${itemId}\` to link this session to the todo, then follow the title and notes. When you finish a stage, run \`bb todo log ${itemId}\` to record progress.`;
  }
  return `First run \`bb todo link ${itemId}\` to link this session to the todo. Use the above \`@thread:...\` thread context (for details run \`bb thread log <threadId> --limit 10\`) and continue the work. When you finish a stage, run \`bb todo log ${itemId}\` to record progress.`;
}

export function buildStartPrompt(
  item: Pick<TodoItem, "id" | "title" | "listName" | "sectionName" | "notes">,
  threads: PromptThread[],
  omittedCount: number,
): string {
  const instruction = buildStartInstruction(item.id, threads.length > 0);
  const assemble = (notesLimit: number, outputLimit: number): string => {
    const parts: string[] = [`Work on ${item.id}: ${item.title}`];
    const placement = [item.listName, item.sectionName]
      .filter((part) => part.length > 0)
      .join(" / ");
    if (placement.length > 0) parts.push(`List: ${placement}`);
    const notes = item.notes.trim();
    if (notes.length > 0 && notesLimit > 0) {
      const truncated = notes.length > notesLimit;
      const body = truncated ? notes.slice(0, notesLimit).trimEnd() : notes;
      parts.push(
        truncated
          ? `Notes: \n${body}\n (Notes truncated, run \`bb todo show ${item.id}\` for the full notes.)`
          : `Notes: \n${body}`,
      );
    } else if (notes.length > 0) {
      parts.push(
        `Notes omitted, run \`bb todo show ${item.id}\` for the full notes.`,
      );
    }
    if (threads.length > 0) {
      const lines = [
        "Linked threads: ",
        ...threads.map((thread) => `@thread:${thread.threadId}`),
      ];
      if (omittedCount > 0) {
        lines.push(
          `Omitted ${omittedCount} other threads, to see them run \`bb todo show ${item.id}\`.`,
        );
      }
      parts.push(lines.join("\n"));
      const clues = threads.flatMap((thread) => {
        if (!thread.outputTail || outputLimit <= 0) return [];
        const tail = clipTail(thread.outputTail, outputLimit);
        return tail.length > 0 ? [`- @thread:${thread.threadId}: ${tail}`] : [];
      });
      if (clues.length > 0)
        parts.push(["Recent context: ", ...clues].join("\n"));
    }
    return parts.join("\n\n");
  };

  let notesLimit = START_NOTES_LIMIT;
  let outputLimit = START_OUTPUT_LIMIT;
  let body = assemble(notesLimit, outputLimit);
  while (
    `${body}\n\n${instruction}`.length > START_PROMPT_LIMIT &&
    (notesLimit > 0 || outputLimit > 0)
  ) {
    if (outputLimit > 0) outputLimit = Math.max(0, outputLimit - 80);
    else notesLimit = Math.max(0, notesLimit - 80);
    body = assemble(notesLimit, outputLimit);
  }
  const combined = body.length > 0 ? `${body}\n\n${instruction}` : instruction;
  if (combined.length <= START_PROMPT_LIMIT) return combined;
  const budget = START_PROMPT_LIMIT - instruction.length - 2;
  if (budget <= 1) return instruction.slice(0, START_PROMPT_LIMIT);
  return `${body.slice(0, budget - 1).trimEnd()}…\n\n${instruction}`;
}
