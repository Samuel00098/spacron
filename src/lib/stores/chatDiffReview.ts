import { writable } from './storeCompat';
import type { FileChange } from '$lib/services/terminal-chat-rich';

interface ReviewFile {
  path: string;
  added: number;
  removed: number;
  /** Changed during the turn, but it is not known by whom. */
  unclear?: boolean;
}

export interface ChatWorkingTreeReview {
  kind: 'working-tree';
  projectId: string;
  repoPath: string | null;
  branch?: string | null;
  baseRef: string;
  files: ReviewFile[];
}

interface ChatTurnReview {
  kind: 'turn';
  standalone: boolean;
  repoPath?: string | null;
  branch?: string | null;
  initialPath: string;
  files: (ReviewFile & { patches: FileChange[] })[];
  onOpenFile: (path: string) => void;
}

export type ChatDiffRequest = ChatWorkingTreeReview | ChatTurnReview;

/** The chat changes selected for the right Review tab. */
export const chatDiffReview = writable<ChatDiffRequest | null>(null);
