import { writable } from './storeCompat';

export interface ChatWorkingTreeReview {
  projectId: string;
  repoPath: string | null;
  baseRef: string;
  files: { path: string; added: number; removed: number }[];
}

/** An explicit request to show a chat's checkout in the right Review tab. */
export const chatWorkingTreeReview = writable<ChatWorkingTreeReview | null>(null);
