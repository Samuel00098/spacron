import { useStore } from '$lib/react/useStore';
import { hostLabel, remoteConnections } from '$lib/stores/remoteWorkspace';
import { moveChatToServer } from '$lib/services/move-chat-machine';

/** The saved servers a chat can move to, shown beside "Move to a server". */
export default function MoveToServerPicker({ recordId, onClose }: { recordId: string; onClose: () => void }) {
  const servers = useStore(remoteConnections);
  return (
    <div className="project-list-chat-move">
      <div className="project-list-chat-move-list">
        {servers.map((server) => (
          <button
            key={server.id}
            type="button"
            role="menuitem"
            className="project-list-chat-move-item"
            title={hostLabel(server.url)}
            onClick={() => {
              // The move switches the whole app to the server, so the menu cannot stay open.
              onClose();
              void moveChatToServer(recordId, server.id);
            }}
          >
            <svg className="project-list-chat-move-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 4h16v7H4zM4 13h16v7H4zM8 7.5h.01M8 16.5h.01" />
            </svg>
            <span className="project-list-chat-move-label">{server.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
