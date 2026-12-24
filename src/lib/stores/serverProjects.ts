import { get, writable } from '$lib/stores/storeCompat';

/**
 * Projects opened on a server. The workspace store forgets them when the server
 * is disconnected, so this list is what brings them back in one click.
 */
export interface ServerProject {
  connId: string;
  root: string;
  name: string;
  opened: number;
}

const KEY = 'spacron:server-projects';
const MAX = 40;

function load(): ServerProject[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((p): p is ServerProject =>
      p && typeof p.connId === 'string' && typeof p.root === 'string' && typeof p.name === 'string' && typeof p.opened === 'number');
  } catch {
    return [];
  }
}

export const serverProjects = writable<ServerProject[]>(load());

function save(list: ServerProject[]): void {
  serverProjects.set(list);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Kept for this session only.
  }
}

const same = (a: { connId: string; root: string }, b: { connId: string; root: string }) => a.connId === b.connId && a.root === b.root;

/** The saved server a project id belongs to. The server's own folder has no tag and opens with every connection, so it is not listed. */
export function serverOfProject(projectId: string, connIds: readonly string[]): string | null {
  return connIds.find((id) => projectId.startsWith(`remote:${id}:`)) ?? null;
}

/** A short stable tag for a folder path, so each box folder gets its own
 *  project id (and so its own saved panes, tasks and layout). */
function folderTag(path: string): string {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h << 5) + h + path.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** The project id of a folder inside a server's own folder. */
export function serverProjectId(connId: string, root: string): string {
  return `remote:${connId}:${folderTag(root)}`;
}

export function rememberServerProject(connId: string, name: string, root: string): void {
  const entry = { connId, root, name, opened: Date.now() };
  save([entry, ...get(serverProjects).filter((p) => !same(p, entry))].slice(0, MAX));
}

export function forgetServerProject(entry: { connId: string; root: string }): void {
  save(get(serverProjects).filter((p) => !same(p, entry)));
}

/** A question asked while a project is on its way to a server. */
export interface ServerQuestion {
  title: string;
  body: string;
  confirm: string;
  alternative?: string;
  cancel?: string;
  /** Shown as a list to pick one from. */
  options?: string[];
  /** Shown as a plain list. */
  items?: string[];
  /** Shown as checkboxes (all checked initially) so the user can pick a subset. */
  selectableItems?: string[];
}

export interface ServerAnswer {
  choice: 'confirm' | 'alternative' | 'cancel';
  option: string | null;
  selected?: string[];
}

export const serverQuestion = writable<(ServerQuestion & { answer: (value: ServerAnswer) => void }) | null>(null);

export function askServerQuestion(question: ServerQuestion): Promise<ServerAnswer> {
  get(serverQuestion)?.answer({ choice: 'cancel', option: null });
  return new Promise((resolve) => {
    serverQuestion.set({
      ...question,
      answer: (value) => {
        serverQuestion.set(null);
        resolve(value);
      },
    });
  });
}
