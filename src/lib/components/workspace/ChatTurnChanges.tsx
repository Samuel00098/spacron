import { useState } from 'react';
import { DiffCard } from '$lib/components/terminal/TerminalChatRich';
import { lineDiff, type FileChange } from '$lib/services/terminal-chat-rich';
import { loadTurnEditSnapshot } from '$lib/services/orchestrator/turn-edit-undo';

export default function ChatTurnChanges({ snapshotId }: { snapshotId: string }) {
  const [changes, setChanges] = useState<FileChange[] | null>(null);

  async function load() {
    const records = await loadTurnEditSnapshot(snapshotId);
    setChanges(records.filter(({ original, written }) => original !== written).map((record) => {
      const lines = lineDiff(record.original ?? '', record.written);
      return {
        path: record.path,
        kind: record.original === null ? 'write' : 'edit',
        lines,
        added: lines.filter(({ type }) => type === 'add').length,
        removed: lines.filter(({ type }) => type === 'del').length,
      };
    }));
  }

  return (
    <details className="chat-turn-changes" onToggle={(event) => {
      if (event.currentTarget.open && changes === null) void load();
    }}>
      <summary>View changes</summary>
      {changes === null ? <div role="status">Loading changes...</div>
        : changes.length ? changes.map((change) => <DiffCard key={change.path} change={change} />)
        : <div role="status">Saved changes are unavailable.</div>}
    </details>
  );
}
