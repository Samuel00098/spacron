/**
 * Full access for computer use by the agents and chats in the app
 * (docs/computer-use.md): their window permissions are answered here instead of
 * in a dialog. Rust marks what concerns money, passwords or account access
 * `sensitive`, and that is still asked.
 */
import { get } from '$lib/stores/storeCompat';
import { computerUse, computerUseFullAccess } from '$lib/stores/settings';
import { answerDesktopGrant, desktopGrantQueue, revokeDesktopGrant, type DesktopGrantRequest } from '$lib/stores/computerUse';
import { pillHandlesGrant } from './agent-pill';

/** Whether Full access answers this one, so no dialog is shown for it. */
export function fullAccessAllows(request: DesktopGrantRequest): boolean {
  return get(computerUse) === true && get(computerUseFullAccess) === true
    // The computer agent has its own setting.
    && !pillHandlesGrant(request)
    // An older backend does not say; then ask.
    && (request.kind !== 'confirm' || request.sensitive === false);
}

/** Who was let in without a question, as Rust names them. */
const letIn = new Set<string>();
const answered = new Set<string>();
let initialized = false;

export function initComputerUseAccess(): void {
  if (initialized) return;
  initialized = true;
  const answerAll = () => {
    for (const request of get(desktopGrantQueue)) {
      const { requestId } = request;
      if (answered.has(requestId) || !fullAccessAllows(request)) continue;
      answered.add(requestId);
      // After this update: answering changes the queue again.
      queueMicrotask(() => {
        answered.delete(requestId);
        if (!fullAccessAllows(request)) return;
        if (request.kind !== 'confirm') letIn.add(request.sessionId !== null ? `s:${request.sessionId}` : `c:${request.chatId}`);
        answerDesktopGrant(requestId, true);
      });
    }
  };
  desktopGrantQueue.subscribe(answerAll);
  computerUseFullAccess.subscribe((on) => {
    if (on === true) return answerAll();
    // Switched off means asked again from the next step on.
    for (const caller of letIn) void revokeDesktopGrant(caller);
    letIn.clear();
  });
}
