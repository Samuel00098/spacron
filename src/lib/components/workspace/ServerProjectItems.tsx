import { useStore } from '$lib/react/useStore';
import { showToast } from '$lib/stores/notification';
import { hostLabel, remoteConnections } from '$lib/stores/remoteWorkspace';
import { forgetServerProject, serverProjects } from '$lib/stores/serverProjects';

const failed = (error: unknown) => showToast(error instanceof Error ? error.message : String(error), 'error');

function ServerIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 4h16v7H4zM4 13h16v7H4zM8 7.5h.01M8 16.5h.01" />
    </svg>
  );
}

/** "Open on <server>", once per saved server, in a project's menu. */
export function OpenOnServerItems({ path, name, onClose }: { path: string; name: string; onClose: () => void }) {
  const servers = useStore(remoteConnections);
  return servers.map((server) => (
    <button
      key={server.id}
      type="button"
      role="menuitem"
      className="projects-scope-action-item"
      title={hostLabel(server.url)}
      onClick={() => {
        // The whole app switches to the server.
        onClose();
        void import('$lib/services/open-on-server').then((m) => m.openOnServer(path, name, server.id)).catch(failed);
      }}
    >
      <ServerIcon />
      <span className="projects-scope-action-label">Open on {server.name}</span>
    </button>
  ));
}

/** Projects opened on a server before; one click connects and opens. */
export function ServerProjectRows({ query, onClose }: { query: string; onClose: () => void }) {
  const servers = useStore(remoteConnections);
  const names = new Map(servers.map((s) => [s.id, s.name]));
  const shown = useStore(serverProjects).filter((p) => {
    const server = names.get(p.connId);
    return server !== undefined && (!query || [p.name, p.root, server].some((text) => text.toLowerCase().includes(query)));
  });
  if (shown.length === 0) return null;
  return (
    <>
      <div className="projects-scope-section-heading">
        <span>On servers</span>
      </div>
      <div className="projects-scope-section">
        {shown.map((project) => {
          const server = names.get(project.connId)!;
          return (
            <div key={`${project.connId}:${project.root}`} className="projects-scope-item">
              <div className="projects-scope-item-main">
                <button
                  type="button"
                  className="projects-scope-row"
                  title={`${project.root} on ${server}`}
                  aria-label={`Open ${project.name} on ${server}`}
                  onClick={() => {
                    onClose();
                    void import('$lib/services/open-on-server').then((m) => m.openServerProject(project)).catch(failed);
                  }}
                >
                  <span className="projects-scope-row-icon" aria-hidden="true"><ServerIcon /></span>
                  <span className="projects-scope-row-label">{project.name}</span>
                  <span className="projects-scope-server">{server}</span>
                </button>
                <button
                  type="button"
                  className="projects-scope-server-remove"
                  title="Remove from this list. The project stays on the server."
                  aria-label={`Remove ${project.name} on ${server} from the list`}
                  onClick={() => forgetServerProject(project)}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
