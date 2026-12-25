import ConfirmDialog from './ConfirmDialog';
import { useStore } from '$lib/react/useStore';
import { answerLinkApproval, linkApprovals } from '$lib/services/machine-links';

/**
 * Asks whether an agent here, or on a server, may start or redo work on a
 * linked machine.
 * Mounted once at the app root; renders nothing while nothing is waiting, as
 * ConfirmDialog requires. Escape and an outside click decline.
 */
export default function LinkApprovalHost() {
  const queue = useStore(linkApprovals);
  const request = queue[0];
  if (!request) return null;

  const who = `${request.agent?.trim() || 'An agent'}${request.from ? ` on ${request.from}` : ''}`;
  const where = request.workspace === 'main' ? 'in the main checkout' : request.workspace === 'existing' ? 'in an existing worktree' : 'in a new worktree';
  return (
    <ConfirmDialog
      userOnly
      key={request.requestId}
      title={`Let ${who} use ${request.machine}?`}
      body={
        <>
          <p style={{ margin: '0 0 8px' }}>
            {request.handle ? (
              <>{who} wants to send more work to <strong>{request.handle}</strong></>
            ) : (
              <>{who} wants to start <strong>{request.preset}</strong> {where}</>
            )}
            {request.folder ? <> in the folder <strong>{request.folder}</strong></> : null} on <strong>{request.machine}</strong>.
          </p>
          <p style={{ margin: '0 0 8px', maxHeight: 180, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {request.text}
          </p>
          <p style={{ margin: 0 }}>
            This allows it once.
            {queue.length > 1 ? ` ${queue.length - 1} more waiting.` : ''}
          </p>
        </>
      }
      confirmLabel="Allow once"
      cancelLabel="Don't allow"
      onConfirm={() => answerLinkApproval(request.requestId, true)}
      onCancel={() => answerLinkApproval(request.requestId, false)}
    />
  );
}
