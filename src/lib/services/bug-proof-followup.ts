/**
 * Explicit, single follow-up dispatch for a local bug proof.
 *
 * Only called after the user confirms a previewed message. Like the initial
 * report dispatch, it sends text only through the existing shared chat sender,
 * never attaches screenshots/recordings, and dedupes by proof id so a double
 * click or repeated confirmation cannot dispatch twice. A failed send stays
 * retryable.
 */
import { sendToSharedAgentChat } from './shared-agent-send';
import { BUG_REPORT_LIMIT, reportLength } from './bug-report';
import type { BugProof } from './bug-proof';

export interface BugProofFollowUpResult {
  proofId: string;
  paneId: number;
  sentAt: number;
  text: string;
}

const inFlight = new Map<string, Promise<BugProofFollowUpResult>>();
const completed = new Map<string, BugProofFollowUpResult>();

export function __resetBugProofFollowUpForTests(): void {
  inFlight.clear();
  completed.clear();
}

export async function dispatchBugProofFollowUp(
  proof: Pick<BugProof, 'id' | 'projectId' | 'checkout' | 'agentCommand'>,
  text: string,
): Promise<BugProofFollowUpResult> {
  if (!proof.id) throw new Error('This proof has no local record to follow up on.');
  const existing = completed.get(proof.id);
  if (existing) return existing;
  const pending = inFlight.get(proof.id);
  if (pending) return pending;

  const body = text.trim();
  if (!body) throw new Error('Enter a follow-up message to send.');
  if (reportLength(body) > BUG_REPORT_LIMIT) {
    throw new Error(`Follow-up is too long for the ${BUG_REPORT_LIMIT}-character limit.`);
  }
  if (!proof.projectId) throw new Error('The proof is not linked to an open project.');
  if (!proof.agentCommand) throw new Error('The original agent is not available for a follow-up.');
  if (!proof.checkout) throw new Error('The proof has no checkout folder for a follow-up.');

  const task = (async (): Promise<BugProofFollowUpResult> => {
    const paneId = await sendToSharedAgentChat({
      command: proof.agentCommand,
      projectId: proof.projectId,
      cwd: proof.checkout,
      text: body,
    });
    return { proofId: proof.id, paneId, sentAt: Date.now(), text: body };
  })();

  inFlight.set(proof.id, task);
  try {
    const result = await task;
    completed.set(proof.id, result);
    return result;
  } finally {
    inFlight.delete(proof.id);
  }
}
