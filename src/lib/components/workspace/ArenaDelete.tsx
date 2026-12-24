import { useState } from 'react';
import { createPortal } from 'react-dom';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog';
import { showToast } from '$lib/stores/notification';
import { deleteArenaChats, type ArenaRun, type ArenaCompetitor } from '$lib/stores/agentArena';

/** The same question a thread asks before it is deleted, for a whole run or one competitor's chat. */
export function ArenaDeleteConfirm({ run, competitor, onClose }: {
  run: ArenaRun;
  competitor?: ArenaCompetitor;
  onClose: () => void;
}) {
  const title = run.matchName ?? run.task;
  return createPortal(
    <ConfirmDialog
      danger
      title={competitor ? 'Delete this chat?' : 'Delete this run?'}
      body={competitor
        ? `${competitor.name}’s chat in “${title}” will be stopped and deleted. Its files are kept.`
        : `“${title}” and all its chats will be stopped and deleted. Their files are kept.`}
      confirmLabel="Delete"
      onCancel={onClose}
      onConfirm={() => {
        onClose();
        void deleteArenaChats(run, competitor).catch((error) =>
          showToast(`Could not delete the ${competitor ? 'chat' : 'run'}. ${String(error)}`, 'error'));
      }}
    />,
    document.body,
  );
}

/** Deletes one competitor's chat, from the controls above it. */
export default function ArenaDelete({ run, competitor }: { run: ArenaRun; competitor: ArenaCompetitor }) {
  const [asking, setAsking] = useState(false);
  return <>
    <button type="button" title="Delete chat" aria-label={`Delete chat ${competitor.name}`} onClick={() => setAsking(true)}>Delete chat</button>
    {asking && <ArenaDeleteConfirm run={run} competitor={competitor} onClose={() => setAsking(false)} />}
  </>;
}
