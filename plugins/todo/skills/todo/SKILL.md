---
name: todo
description: Track todos with bb todo, automatically bind the current BB session when work starts, merge meeting or chat details into an existing todo instead of splitting new ones, scan for unblocked work to advance, and start a new session that carries the todo's linked thread context.
---

# Todo

Use `bb todo` whenever the user is working through a deliverable, asks to turn
meeting notes or chat logs into todos, asks for a new session to continue a
todo, or asks the agent to scan the todo list and advance unfinished work.

Todo ids are `T-1`, `T-2`, ...; every command accepts `T-1`, `t-1`, or `1`.
Add `--json` for machine-readable output. Buckets are `focus`, `later`,
`waiting`, and `inbox`; `inbox` holds AI proposals that the user must triage.

## Three rules

1. **Bind the session automatically.** When the conversation starts advancing
   an existing todo, run `bb todo list --json` to match it, then
   `bb todo link <id>` and `bb todo log <id> "<what happened>"`.
   Inside a BB thread this binds the current session without any flag; never
   ask the user to link manually. `bb todo log` also binds the current thread
   unless `--no-link` is passed. Linking again with an empty note does not
   clear a note that is already stored.

2. **One todo is one closable deliverable; its title is the action.** Each todo
   is a concrete deliverable or problem that one session can finish and accept:
   one checkable result. Do not split that into trivia such as "send one
   message" or "change one config line", and do not pack unrelated tasks into a
   grab-bag such as "day-to-day for project X". The title itself must read as
   the executable item. Put background, context, links, and acceptance criteria
   in that todo's `notes` (`--notes`), not in a separate next-step field and not
   in new todos.
   Before extracting todos from meeting notes, chat logs, or a messy request,
   run `bb todo list --status all --json` and check existing items, including
   inbox proposals. If the detail belongs to an existing todo or pending inbox
   proposal, fold it in with `bb todo update <id> --notes "<full notes>"` (plus
   `--reason "<updated evidence>"` for an inbox proposal) or
   `bb todo log <id> "<progress>"`; never create a duplicate todo or proposal
   for it.
   Only propose a genuinely independent deliverable at that grain, and only
   through
   `bb todo propose "<title>" --reason "<source excerpt and why it is independent>"`.
   In extraction scenarios `bb todo add` is forbidden; it is for the user's
   explicit, direct request to add a todo.

   Put the deliverable in a project list and, when it helps, a section:
   `bb todo add "<title>" --list LightSpace --section "Launch"` or
   `bb todo propose "<title>" --reason "..." --list LightSpace --section "Launch"`.
   A title prefix does the same thing when those flags are omitted:
   `#LightSpace/Hosting Station Write demo plan` sets the list, the section, and
   the clean title. `#LightSpace Launch` sets only the list. The prefix is
   recognized only at the start, and only when a non-empty title remains after
   it. Do not invent a new list for a one-off; reuse `bb todo list --json` names.

3. **Scan and advance.** When the user asks to scan the todo list for work,
   run `bb todo scan --json`. Prefer items with `actionable: true` (unfinished,
   not `waiting`, and with no linked thread currently `starting` or `active`),
   especially `focus` before `later`. Run `bb todo link <id>` to bind the current
   session before starting, then record progress with `bb todo log`. Close the
   item with `bb todo done` only when the graded-autonomy rule below says the
   completion is a fact; otherwise suggest it.

## Graded autonomy

Two levels. Do not ask the user to confirm work that is already a fact, and do
not write a judgment straight into the list.

1. **Certain, factual writes happen immediately.** Bind the current session
   with `bb todo link`, append an objective progress log with `bb todo log`,
   and when a deliverable (including an unaccepted inbox proposal) already has
   a closed merge or release check with no leftover follow-up, complete it with
   `bb todo done <id> --note "..."`. Completing a todo also clears all of its
   pending `S-` suggestions, and completing an inbox proposal removes it from
   the inbox while keeping it in `done` so later scans do not re-propose it.
   Those writes land in revision history, so the user can undo them from the
   panel or with `bb todo undo`.
2. **Anything that still takes judgment goes to the suggestion queue.** The
   user confirms it in the panel (or with `bb todo decide`). Do not `update`
   or `done` formal todos yourself when judgment is still required:
   - It looks finished, but a walkthrough or polish pass might remain:
     `bb todo suggest <id> --done --reason "Evidence..." --thread <thr_xxx>`
   - A `later` item has recent real progress and should move, be retitled, or
     be refiled:
     `bb todo suggest <id> --bucket focus --reason "Evidence..." --thread <thr_xxx>`
   - A meeting note or conversation introduces a new deliverable:
     `bb todo propose "Title" --list "..." --section "..." --reason "Evidence..."`
3. **Keep pending suggestions and inbox proposals current on later scans.**
   Always inspect `bb todo suggestions --json` when scanning sessions or
   meetings so stale proposals do not linger just because the user has not
   triaged them yet:
   - Pending inbox proposal is factually completed:
     `bb todo done <id> --note "Evidence..."`
   - Pending inbox proposal has new context, refined scope, or looks probably
     completed (still needs confirmation):
     `bb todo update <id> [--title "..."] [--notes "..."] [--list "..."] [--section "..."] --reason "Updated evidence..."`
     (plus `bb todo link <id>` / `bb todo log <id>`).
   - Pending inbox proposal is cancelled, obsolete, or already covered by
     another todo:
     `bb todo triage <id> --action dismiss --reason "Why it is obsolete..."`
   - Pending `S-` suggestion is superseded or refuted by newer evidence:
     overwrite the same kind with `bb todo suggest <id> ...`, or retract it
     with `bb todo decide <S-id> --dismiss`.

`bb todo suggest` does not change the todo. One pending card is kept per todo
and kind (`complete` or `update`); a repeat updates that card instead of
stacking another. Pass every evidence thread with `--thread` (repeatable, or
comma-separated). With no `--thread`, the current BB thread is attached unless
`--no-link` is set. `--reason` is required. Accepting a card applies it and
writes a revision, so a mistaken accept can be undone.

## Start a session

`bb todo start <id> [--project <projectId>] [--prompt "<extra>"]` spawns a new
thread and links it to the todo in the same step. The prompt names the todo
title, its list/section, a short note, and up to five linked `@thread:` lines
(active threads first, then the most recently linked). There is no separate
next-step paragraph: the title is the action and the notes carry the context.
Project resolution is `--project`, then the newest linked thread that still has
a project, then the current bb project. Pass `--project` when all three are
missing.

The panel button “New thread” only prefills the composer. A session opened that way
does not exist until the user sends, so its prompt tells the new agent to run
`bb todo link <id>` first. `bb todo start` has already linked the spawned
thread; do not treat a missing link as an error if `bb todo show <id>` lists it.

## Commands

- `bb todo list [--status open|inbox|done|all] [--bucket focus|later|waiting|inbox] [--list <name>] [--section <name>] [--search <query>] [--json]`
- `bb todo show <id> [--json]`
- `bb todo add <title> [--bucket focus|later|waiting] [--list <name>] [--section <name>] [--notes <text>] [--link-current] [--json]`
- `bb todo propose <title> --reason <text> [--list <name>] [--section <name>] [--notes <text>] [--link-current] [--json]`
- `bb todo suggest <id> --reason <text> [--done] [--bucket focus|later|waiting] [--title <text>] [--list <name>] [--section <name>] [--notes-append <text>] [--thread <threadId>]... [--no-link] [--json]`
- `bb todo suggestions [--json]`
- `bb todo decide <S-id> --accept|--dismiss [--json]`
- `bb todo triage <id> --action accept|merge|dismiss [--bucket focus|later|waiting] [--into <target-id>] [--list <name>] [--section <name>] [--reason <text>] [--json]`
- `bb todo log <id> <text> [--no-link] [--json]`
- `bb todo link <id> [--thread <threadId>] [--note <text>] [--json]`
- `bb todo unlink <id> [--thread <threadId>] [--json]`
- `bb todo start <id> [--project <projectId>] [--prompt <extra>] [--json]`
- `bb todo done <id> [--note <text>] [--json]` / `bb todo reopen <id> [--json]`
- `bb todo update <id> [--title <text>] [--bucket focus|later|waiting] [--list <name>] [--section <name>] [--notes <text>] [--reason <text>] [--json]`
- `bb todo move <id>... [--before <id>] [--bucket focus|later|waiting] [--list <name>] [--section <name>] [--json]`
- `bb todo batch complete|delete|move <id>... [--bucket focus|later|waiting] [--list <name>] [--section <name>] [--json]`
- `bb todo color <list> <blue|orange|green|purple|rose|teal|amber|indigo> [--json]`
- `bb todo rm <id> [--json]`
- `bb todo scan [--list <name>] [--section <name>] [--json]`
- `bb todo history [--limit <n>] [--json]`
- `bb todo undo [rev] [--json]`

`--next-step` is retired from the model but still accepted by `add`, `propose`,
`update`, and `log` for older scripts; the text is appended to `notes` instead
of failing. New work should always use `--notes` or put the detail in the title.

## Lists, sections, and undo

Project lists use eight palette colors. The first eight lists each get a
different color; later lists reuse a stable hash. `bb todo color` changes one
list without moving its todos.

`bb todo move` places those formal todos, in the given order, immediately
before `--before` in that bucket. Without `--before` they append to the
bucket, or to the `--list` / `--section` group when those flags are set.
Omitting `--list` or `--section` keeps each todo's current value; an empty
string clears it. `bb todo batch` completes, deletes, or refiles every id in
one undoable change. `move` requires at least one of `--bucket`, `--list`, and
`--section`, and changes only the fields you pass. The panel drag handle calls
`move`. Shift-click selects the visible range and Ctrl/Cmd-click toggles one
row; the batch bar calls `batch`. Agents use these commands rather than the
panel.

`bb todo rm` soft-deletes. Logs and linked threads stay in the database.
`bb todo history` shows recent creates, edits, completions, triage, and
deletes. `bb todo undo` restores the newest of those that has not already been
undone, including a merged-away proposal and the target it was merged into.
Pass a revision number to undo that one instead. Do not undo just to tidy
history; undo when a write was wrong.

Only accept or merge an inbox proposal (`triage --action accept|merge`) or
accept an `S-` suggestion (`decide --accept`) when the user asks: promoting a
judgment call into the formal todo list is the user's confirmation. Keeping the
pending queue accurate — updating an inbox proposal with `bb todo update`,
completing a factually finished inbox proposal with `bb todo done`, dismissing
an obsolete inbox proposal with `bb todo triage --action dismiss --reason`, or
retracting an invalidated `S-` suggestion with `bb todo decide --dismiss` — is
expected during scans and stays undoable via `bb todo undo`.
