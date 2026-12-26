/**
 * The phone's side of the desktop's chat row actions: where a chat works, filing it
 * away, and merging its worktree. Same rules as the desktop, with results the phone can show.
 */
import { invoke } from '@tauri-apps/api/core';
import type { GitBranchInfo } from '$lib/stores/zustand/gitBranch';
import { get } from '$lib/stores/storeCompat';
import { chatShowWorkspace, chatSnoozeTimes } from '$lib/stores/chatViewSettings';
import { closeProjectListChat, projectListChat, selectedStandaloneChatId, showStandaloneStructuredChat, standaloneChatOpen, startStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { refreshProjectWorktrees } from '$lib/stores/projectWorktrees';
import { chatWorktreeBranch, isInWorktree, unmergedChatWorktree } from '$lib/components/workspace/chatWorkspace';
import { snoozePresets } from '$lib/components/workspace/chatRecency';
import { mergeTaskWorktree } from '$lib/services/orchestrator/worktree-manager';
import { worktreeForPath } from '$lib/services/project-worktrees';
import { createThreadWorktree } from '$lib/services/thread-worktree';
import { archiveStructuredRecord, dismissAwaitingAnswer, listStandaloneStructuredRecords, moveEmptyStructuredRecord, recordItemsSnapshot, renameStructuredRecord, updateStandaloneStructuredRecord, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { busyChatsInFolder, ensureStandaloneRecordStarted } from '$lib/services/structured-chat/standalone-structured';

export interface PhoneChatProject { id: string; root_path: string }

async function remoteStart(projectId: string) {
  const info = await invoke<GitBranchInfo>('workspace_git_branches', { projectId }).catch(() => null);
  if (!info?.current) return null;
  return [info.upstream, `origin/${info.current}`].find(ref => ref && info.remote.includes(ref)) || null;
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Folder name of the worktree a project chat works in; null in the project folder itself. */
export function phoneChatWorktree(record: StructuredSessionRecord, root: string | undefined): string | null {
  return root && record.projectId && !record.standalone && isInWorktree(root, record.cwd) ? folderName(record.cwd) : null;
}

/** Where a chat works, when it can come back from a snooze, and the worktrees it could still be moved to before its first message. */
export async function phoneChatDetails(record: StructuredSessionRecord, project: PhoneChatProject | undefined, busy: boolean) {
  const snooze = snoozePresets(Date.now(), get(chatSnoozeTimes)).map(({ id, label }) => ({ id, label }));
  if (!project || record.standalone) return { project: false as const, snooze };
  const rows = (await refreshProjectWorktrees(project.id, project.root_path)).filter((row) => !row.missing);
  const main = rows.find((row) => row.is_main);
  const worktree = phoneChatWorktree(record, project.root_path);
  const selected = worktreeForPath(rows, record.cwd);
  const branch = worktree
    ? await chatWorktreeBranch(project.id, record.cwd).catch(() => null)
    : selected?.branch ?? main?.branch ?? null;
  // Merging while an agent edits the folder would take half its work, so nothing is offered then.
  const settled = !busy && busyChatsInFolder(record.id).length === 0;
  const unmerged = worktree && settled
    ? await unmergedChatWorktree(project.id, project.root_path, record.cwd).catch(() => null)
    : null;
  const empty = !recordItemsSnapshot(record.id).some((item) => item.kind === 'user');
  return {
    project: true as const,
    snooze,
    worktree,
    branch,
    remoteRef: empty ? await remoteStart(project.id) : null,
    target: main?.branch ?? null,
    unmerged: Boolean(unmerged),
    show: get(chatShowWorkspace),
    options: empty ? rows.map((row) => ({
      id: row.path,
      label: row.branch ?? row.name,
      main: row.is_main,
      selected: worktree ? row === selected && !row.is_main : row.is_main,
    })) : [],
  };
}

/** Pick the folder of a chat that has no messages yet: a listed worktree, or a new one of its own. */
export async function setPhoneChatWorkspace(record: StructuredSessionRecord, project: PhoneChatProject | undefined, params: { path?: unknown; create?: unknown; baseRef?: unknown; onWarning?: (message: string) => void }): Promise<void> {
  if (!project || record.standalone) throw new Error('This chat is not in a project.');
  if (recordItemsSnapshot(record.id).some((item) => item.kind === 'user')) throw new Error('This chat has already started, so it stays where it is.');
  let cwd: string;
  if (params.create === true) {
    const baseRef = params.baseRef;
    if (baseRef != null && (typeof baseRef !== 'string' || baseRef !== await remoteStart(project.id))) {
      throw new Error('That remote branch is unavailable. Reopen the chat to refresh the branch choices.');
    }
    cwd = (await createThreadWorktree({
      projectId: project.id, threadId: record.id, title: record.title,
      ...(typeof baseRef === 'string' ? { baseRef, onWarning: params.onWarning } : {}),
    })).path;
  } else {
    // Only folders git lists for this project, never a path the phone made up.
    const row = (await refreshProjectWorktrees(project.id, project.root_path)).find((entry) => entry.path === params.path && !entry.missing);
    if (!row) throw new Error('That worktree is no longer available.');
    cwd = row.is_main ? project.root_path : row.path;
  }
  if (!await moveEmptyStructuredRecord(record.id, cwd)) throw new Error('This chat has already started, so it stays where it is.');
  await ensureStandaloneRecordStarted(record.id);
}

export async function mergePhoneChat(record: StructuredSessionRecord, project: PhoneChatProject | undefined): Promise<{ merged: boolean; message: string }> {
  if (!project || !phoneChatWorktree(record, project.root_path)) throw new Error('This chat already works in the project folder.');
  if (busyChatsInFolder(record.id).length) throw new Error('Another chat is still working in this worktree.');
  const [branch, rows] = await Promise.all([
    chatWorktreeBranch(project.id, record.cwd),
    refreshProjectWorktrees(project.id, project.root_path),
  ]);
  const target = rows.find((row) => row.is_main)?.branch;
  if (!branch) throw new Error('This worktree is not on a branch, so there is nothing to merge.');
  if (!target) throw new Error('The project folder is not on a branch.');
  const result = await mergeTaskWorktree(project.id, {
    path: record.cwd, branch, baseBranch: target, baseCommit: '', createdAt: 0,
  }, false);
  void refreshProjectWorktrees(project.id, project.root_path);
  if (result.alreadyUpToDate) return { merged: true, message: `Nothing to merge. ${target} already has everything from ${branch}.` };
  if (!result.success) return { merged: false, message: result.message || 'Merge failed.' };
  return { merged: true, message: `Merged ${branch} into ${result.mergedInto}.` };
}

/** Move the desktop off a chat that is leaving its list. */
async function leaveChat(record: StructuredSessionRecord): Promise<void> {
  if (record.standalone) {
    if (get(selectedStandaloneChatId) !== record.id) return;
    const next = listStandaloneStructuredRecords().find((entry) => entry.id !== record.id);
    if (!get(standaloneChatOpen)) selectedStandaloneChatId.set(next?.id ?? null);
    else if (next) showStandaloneStructuredChat(next.id);
    else startStandaloneStructuredChat();
  } else if (record.projectId && get(projectListChat)?.recordId === record.id) {
    await openNextProjectChat(record.projectId, record.id, record.cwd).catch(() => {
      if (get(projectListChat)?.recordId === record.id) closeProjectListChat();
    });
  }
}

export async function updatePhoneChat(record: StructuredSessionRecord, busy: boolean, action: unknown, preset: unknown): Promise<void> {
  if (!record.standalone && !record.listChat) throw new Error('Manage this pane chat on the desktop.');
  switch (action) {
    case 'pin':
    case 'unpin':
      updateStandaloneStructuredRecord(record.id, action === 'pin' ? { pinned: true, settledAt: null, snoozedUntil: null } : { pinned: false });
      return;
    case 'snooze': {
      const choice = snoozePresets(Date.now(), get(chatSnoozeTimes)).find((entry) => entry.id === preset);
      if (!choice) throw new Error('Choose when this chat should come back.');
      updateStandaloneStructuredRecord(record.id, { snoozedUntil: choice.until, settledAt: null });
      return;
    }
    case 'settle':
      if (busy) throw new Error('Wait for the current turn to finish.');
      dismissAwaitingAnswer(record.id);
      updateStandaloneStructuredRecord(record.id, { settledAt: Date.now(), snoozedUntil: null, lastCompletedAt: null });
      return;
    case 'activate':
      updateStandaloneStructuredRecord(record.id, { settledAt: null, snoozedUntil: null });
      return;
    case 'rename':
      if (typeof preset !== 'string' || !preset.trim()) throw new Error('Enter a name for this chat.');
      if (!renameStructuredRecord(record.id, preset)) throw new Error('Could not rename this chat.');
      return;
    case 'archive':
      if (busy) throw new Error('Wait for the current turn to finish.');
      if (!archiveStructuredRecord(record.id, true)) throw new Error('Could not archive this chat.');
      await leaveChat(record);
      return;
    default:
      throw new Error('Unknown chat action.');
  }
}
