import ConfirmDialog from './ConfirmDialog';
import { useStore } from '$lib/react/useStore';
import { answerDesktopGrant, desktopGrantQueue } from '$lib/stores/computerUse';
import { pillHandlesGrant } from '$lib/services/agent-pill';
import { fullAccessAllows } from '$lib/services/computer-use-access';
import { computerUseFullAccess } from '$lib/stores/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';

/**
 * Asks the user whether an agent may see, or control, their desktop
 * (docs/computer-use.md).
 *
 * One dialog at a time, oldest request first. Escape, an outside click and
 * "Don't allow" all decline: the agent's tool call is waiting on the answer,
 * and the safe one has to be the easiest to give.
 *
 * Mounted once at the app root and renders nothing while the queue is empty —
 * the dialog itself is conditional, as ConfirmDialog requires.
 */
export default function DesktopGrantHost() {
  // Redraw when Full access is switched while requests wait.
  useStore(computerUseFullAccess);
  // The pill at the top of the screen asks for its own agent.
  const queue = useStore(desktopGrantQueue).filter((entry) => !pillHandlesGrant(entry) && !fullAccessAllows(entry));
  const request = queue[0];
  if (!request) return null;

  const who = request.agentName?.trim() || (request.chatId ? 'Spacron chat' : 'An agent');
  const windowLabel = (
    <>
      <strong>“{request.windowTitle ?? 'untitled'}”</strong>
      {request.process ? <> ({request.process})</> : null}
    </>
  );
  const control = request.kind === 'control';
  const confirm = request.kind === 'confirm';
  const voice = request.chatId?.startsWith('voice:') ?? false;
  const lasts = confirm
    ? 'Confirming allows this single action only.'
    : voice
    ? 'While the call is on, pictures of any window you allow are sent to Google. The permission lasts until the call ends.'
    : request.chatId
    ? 'The permission lasts until this chat reply is finished.'
    : "The permission lasts until this agent's session ends.";
  const waiting = queue.length - 1;

  const what =
    confirm ? (
      <>{request.action?.trim() || 'perform a sensitive action'} in {windowLabel}</>
    ) : request.kind === 'window_list' ? (
      <>see the list of your open windows: their titles, apps and positions, and the names on your taskbar and desktop</>
    ) : control ? (
      <>control the window {windowLabel}: click, type and press keys in it and in its own menus and dialogs</>
    ) : (
      <>see the window {windowLabel}: what is written in it and a screenshot of it</>
    );

  return (
    <ConfirmDialog
      userOnly
      key={request.requestId}
      title={
        confirm
          ? `Confirm action by ${who}?`
          : control
          ? `Let ${who} control a window?`
          : `Let ${who} see your screen?`
      }
      danger={control || confirm}
      body={
        <>
          <p style={{ margin: '0 0 8px' }}>
            {confirm ? <>{who} is about to {what}.</> : <>{who} wants to {what}.</>}
          </p>
          {request.reason && request.reason !== '(no reason given)' ? (
            // The agent's own words: plain text, quoted, never trusted as markup.
            <p style={{ margin: '0 0 8px' }}>Its reason: “{request.reason}”</p>
          ) : null}
          <p style={{ margin: 0 }}>
            {confirm
              ? ''
              : control
              ? `A purple cursor shows where it clicks and types. Press ${formatShortcutLabel('Ctrl+Alt+Esc')} or tap Escape twice at any time to stop it and withdraw every permission. `
              : 'It can look but not click or type. '}
            {lasts}
            {waiting > 0 ? ` ${waiting} more request${waiting === 1 ? '' : 's'} waiting.` : ''}
          </p>
        </>
      }
      confirmLabel={confirm ? 'Allow once' : control ? 'Allow control' : 'Allow'}
      cancelLabel={confirm ? 'Cancel' : "Don't allow"}
      onConfirm={() => answerDesktopGrant(request.requestId, true)}
      onCancel={() => answerDesktopGrant(request.requestId, false)}
    />
  );
}
