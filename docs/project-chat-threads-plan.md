# Project chats that work like standalone chats

Status: plan, not started (2026-12-10).

## The idea

Today a project's chat is tied to one agent pane: each chat is a pane in the
project's terminal grid, and the project shows one chat per agent. Standalone
chats already work differently: a list of chats on the left, one open chat in
the main panel, no terminal behind them, and the agent only starts when you send
the first message.

This plan gives projects the same layout: a list of chats under each project,
a "New chat" button, and the selected chat in the main panel, while running
in the project's own folder (or a worktree of it).

```
Project
  ├─ Planning chat
  ├─ Build login page · Working
  ├─ Review · Needs input
  ├─ Claude (terminal)        ← existing agent panes still listed
  └─ + New chat
```

## What already exists

| Piece | Where | What it gives us |
| --- | --- | --- |
| Standalone runtime | `services/structured-chat/standalone-structured.ts` | Virtual panes (negative ids, no grid slot, no PTY), lazy start on first send, agent switching |
| Chat records | `services/structured-chat/session-store.ts` (`StructuredSessionRecord`) | One record per chat with `projectId`, `cwd`, `provider`, `lifecycle`, title, pin and archive state. Already persisted. |
| Standalone list UI | `components/workspace/StandaloneChatsSidebar.tsx`, `StandaloneChatPanel.tsx` | Chat list, rename, pin, delete, main chat view (`TerminalChatView`) |
| Thread store | `stores/chatThreads.ts` | `threadsByProject`, `moveStandaloneChatToProject` |
| Chat-to-project promotion | `promoteStandaloneStructuredChatToProject` | Proves a record can move from a scratch folder into a project |

## What stops "many chats per project" today

1. **Every project chat takes a grid pane.** `restoreStructuredSessions` calls
   `createTerminalSession` for each chat record, so ten chats would mean ten panes.
2. **Restore keeps only one chat per agent per folder.** It groups
   `openChatRecords(projectId)` by provider + account + folder, reopens the newest,
   and marks the older ones `closed`. Several Claude chats in one project would
   collapse into one on the next restart.
3. **No project-level chat list.** The project only knows its panes, not a list of chats.

## Plan

### Phase 1: chat list in a project (no behaviour change for existing panes)

- Add `origin: 'thread'` (or a `paneless: true` flag) to `StructuredSessionRecord`
  for project chats that live in the list instead of the grid.
- Run them on virtual panes, reusing `virtualPaneForStandaloneRecord`,
  `attachStandaloneRecordToPane` and the lazy start from the standalone runtime.
  Factor out a shared `ensureRecordStarted(recordId)` that skips the scratch-folder
  step when the record already has a project `cwd`.
- Exclude these records from `openChatRecords` / `restoreStructuredSessions`, so
  the one-per-agent rule and the grid restore stay exactly as they are for panes.
  They restore lazily instead: hydrate the history on open, start the agent on send.
- New `ProjectChatsSidebar` (based on `StandaloneChatsSidebar`) listing
  `listStructuredSessions({ projectId })` records plus the project's existing
  agent panes as rows. Clicking a pane row focuses that pane; clicking a chat row
  opens it in the main panel.
- "New chat" creates a record with the project's `cwd` and the default agent.
- Drafts per chat, rename, pin, archive, delete: reuse the standalone actions.

Done when: a project can hold several chats with the same agent, they survive a
restart, and terminal panes behave as before.

### Phase 2: where each chat works

- On "New chat", choose **Project folder** (default), an existing worktree, or
  **New worktree**; the worktree path is the record's `cwd`.
  Built (2026-12-10) on **project worktrees** (`.spacron/trees/`, `project-worktrees.ts`),
  not the agent-isolated ones in `docs/local-agent-worktrees.md`: those are swept
  once their agent stops, and a chat is not an agent session, so the sweep could
  delete a chat's checkout. Project worktrees are listed in the sidebar and only
  removed by hand. A new one is named `chat-MMDD-HHMMSS`.
- Warn when two working chats share the project folder.
- Deleting or archiving a chat never deletes its worktree without asking.

### Phase 3: status and alerts

- Show `working` / `needs input` / `done` on each row from the record's
  `lifecycle` and the provider's live status.
- Feed the same states into Spacron's inbox and alerts. Paneless chats have no
  terminal, so they must report from the structured provider's events, not
  from the PTY hooks that panes use today.
- Unread dot when a chat finishes while you are looking at another one.

Built 2026-12-10: rows read `agentTurnStates` (Needs you / working dot / Failed /
New reply / Continues at…); the chat notifier treats a list chat as in view only
while the chat layer shows it, posts its turns to the project inbox (mailbox),
and "View chat" opens it over its project.

### Continue after a usage limit resets (must keep working)

Settings > Chat > "Continue chats automatically when a usage limit resets"
(`chatUsageAutoContinue`) sends "Continue where you left off." one minute after the
limit resets.

The catch: the timer is a React effect inside `TerminalChatView`
(`TerminalChatView.tsx`, the `trailingUsageLimit` effect), and `StructuredChatView`
has its own copy. It only runs while that chat is on screen. In a list of chats,
only the selected one is on screen, so a chat in the background that hits a limit
would never continue.

Plan (Phase 3):

- Move the timer out of the view into a small service, e.g.
  `services/structured-chat/usage-continue.ts`, keyed by record id. It watches each
  live chat's items for a trailing usage limit, whether or not the chat is shown.
- Both views keep their checkbox on the limit card; they just read and write the service.
- Remember which limits were already continued on the record (not only in memory),
  so a restart does not send "continue" twice.
- After an app restart, a chat whose limit has already reset continues once; a chat
  still waiting gets its timer back.
- **Agent switch:** if the user switches agent while a chat is waiting for a reset,
  cancel that wait. The new agent picks up through the automatic handover instead of
  receiving a "continue" meant for the old one.
- The sidebar row shows "Continues at 3:40 PM" while a chat is waiting.

Built 2026-12-10 as `usage-continue.ts`, started from AppShell. It owns list and
standalone chats (only the shown one of those is drawn); grid and terminal chats
keep the view timer, which now skips owned chats so nothing sends twice. The
continued limit is saved as `continuedLimitId`.

Tests: a chat not on screen continues after its reset; a switch cancels the pending
continue; a restart does not double-send.

### Phase 4: polish

- Move a chat between projects, or from standalone into a project
  (`moveStandaloneChatToProject` already covers the standalone case).
- Side chats (`/side`, `/btw`) work in project chats the same as in standalone chats.
- Search across a project's chats.

Built 2026-12-10:
- **Move**: a Move button on standalone chat rows only (`moveChatToProject`); a
  project's chats belong to it and do not move to another project (decided
  2026-12-10, removed from project rows). The agent is closed, the chat works in the target
  project's folder, and the next message hands the conversation over, the same as an
  agent switch. A standalone chat's own files stay in its chat folder.
  (`moveStandaloneChatToProject` was for the older chat threads, not these records.)
- **Side chats**: `/side` already forked into the right sidebar, which stays visible
  beside the chat layer. Alerts and "View chat" now treat a side chat as a side chat,
  not as the project chat it came from. `/fork` gives a new chat in the same list.
- **Search**: "Search chats" in the project's chat menu filters its chats by title
  and message text, with the matching text under each result.

## Decision: agent switching (2026-12-10)

The new project chats **can switch agent mid-chat**, the same as standalone chats:
the full Agent → Model → Reasoning picker, `/agent`, and the same switch path
(`switchStandaloneStructuredAgent` → `switchStructuredAgent`, history carried over
through `seedContext`). Build it in Phase 1 by reusing the standalone switch code.

This replaces the 2026-11-27 rule in `docs/unified-multi-agent-structured-chat-plan.md`
for these list chats only. Existing project chat panes in the grid keep that rule
and still stay on their own agent.

When a chat switches agent while it is in a worktree, the new agent starts in the
same worktree.

### Automatic context handover on switch

Switching agent hands the context to the next agent by itself. There is **no handoff
pop-up** in these chats: pick the agent, and the next message you send goes to it
with the context attached.

What happens today (`switchStructuredAgent` → `openRecordInPane`): the switch sets
`seedContext`, and the next prompt carries `buildSideChatContext(history)`. That
block has only the last 20 user and assistant messages (24,000 characters at most).
It leaves out what the agent did: files edited, commands run, an unfinished turn,
the chat's `/goal`.

The handover pop-up (`HandoffHistoryModal`, `handoff-coordinator.ts`) builds a
fuller brief, but asks the user first.

Plan:

- Add `buildSwitchHandoffContext(record, items)` next to `buildHandoffPrompt` in
  `handoff-coordinator.ts`, reusing its `summariseItems` (files touched, tool summary).
  The brief holds:
  - the chat's goal, if set;
  - the recent conversation (same limits as today);
  - files the previous agent changed and the commands it ran;
  - a line saying the previous turn was stopped part-way, when it was;
  - the folder or worktree it is working in.
- In `openRecordInPane`, use that brief instead of `buildSideChatContext` when the
  record was just switched (a new `switchedFrom` field on the record, cleared once sent).
- Leave the switch notice in the chat ("Switched to Codex · gpt-5"), and let the user
  open it to see exactly what was handed over.
- The new agent reads that brief once, with the first message after the switch; after
  that it has its own session.
- Switching back to an agent used earlier in the chat still sends a fresh brief, since
  its old session does not know what the other agent did.
- The handover pop-up stays where it is used today (terminal panes, agent history);
  only these chats skip it.

Tests: a switch after file edits sends a brief that lists those files; the brief is
sent once, not with every message; no modal opens on switch.

Built 2026-12-10. The brief is `buildSwitchHandoffContext` in
`structured-chat/handoff-summary.ts` (not `handoff-coordinator.ts`: the session store
cannot import the coordinator without a cycle, so `summariseItems` moved there and the
coordinator imports it). The record field is `handoverFrom` (agent, folder, stopped
part-way). It is set by an agent switch, a switch before the agent started, and a move
to another project; forks do not inherit it. The brief goes in the same context tags
as before, so an agent that echoes the prompt still shows only what the user typed.

## What must not change

- Terminal panes, CLI mode, the terminal chat view, and agent, worktree and lease
  lifecycles.
- Existing project chat panes and how they restore.
- Standalone chats.

## Risks

- **Two chats editing the same files.** Mitigated by the worktree option and the warning.
- **Many agent processes.** Chats start only on send; consider stopping idle
  agents after a timeout and resuming them from `nativeSessionId`.
- **Records in two places.** The thread store (`chatThreads.ts`) and the session store both
  describe chats. New project chats should live only in the session store, as
  standalone structured chats do.

## Tests

- Session store: several chats with the same provider in one project all survive
  a restore; paneless records never create grid panes.
- Lazy start: a project chat uses the project `cwd`, never a scratch folder.
- Sidebar: chat rows and pane rows both appear; deleting the active chat selects the next one.
