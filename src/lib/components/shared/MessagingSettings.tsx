import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { bots } from '$lib/services/bots/bots';
import {
  connectMessaging,
  disconnectMessaging,
  linkLabel,
  messagingStatus,
  pairMessaging,
  PLATFORM_NAMES,
  refreshMessaging,
  removeMessagingLink,
  updateMessagingLink,
  type MessagingPlatform,
  type MessagingPlatformStatus,
} from '$lib/services/messaging';
import { showToast } from '$lib/stores/notification';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import Dropdown from './Dropdown';
import './MessagingSettings.css';

/** Pasted into Slack's "From a manifest" so no permission has to be picked by hand. */
export const SLACK_MANIFEST = JSON.stringify({
  display_information: { name: 'Spacron' },
  features: {
    app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    bot_user: { display_name: 'Spacron', always_online: false },
  },
  oauth_config: {
    scopes: { bot: ['app_mentions:read', 'channels:read', 'chat:write', 'groups:read', 'im:history', 'im:read', 'reactions:write', 'users:read'] },
  },
  settings: {
    event_subscriptions: { bot_events: ['app_mention', 'message.im'] },
    socket_mode_enabled: true,
  },
}, null, 2);

const SETUP: Record<MessagingPlatform, { page: string; url: string; steps: string }> = {
  telegram: {
    page: 'Open BotFather',
    url: 'https://t.me/BotFather',
    steps: 'Message BotFather in Telegram, send /newbot, then paste the token it gives you.',
  },
  discord: {
    page: 'Open Discord apps',
    url: 'https://discord.com/developers/applications',
    steps: 'Create an application, open Bot, choose Reset Token, then paste the token.',
  },
  slack: {
    page: 'Open Slack apps',
    url: 'https://api.slack.com/apps?new_app=1',
    steps: 'Create an app from a manifest (copy it here) and install it. Paste the bot token (xoxb-) from OAuth & Permissions, and an app-level token (xapp-) with connections:write from Basic Information.',
  },
};

const errorText = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : 'Something went wrong. Try again.');

function PlatformRow({ info }: { info: MessagingPlatformStatus }) {
  const { platform } = info;
  const name = PLATFORM_NAMES[platform];
  const setup = SETUP[platform];
  const [token, setToken] = useState('');
  const [appToken, setAppToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const off = info.status === 'off';
  const ready = Boolean(token.trim()) && (platform !== 'slack' || Boolean(appToken.trim()));

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await task(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  const problem = error || info.error;
  return <div className="settings-control-row user-only messaging-platform" role="group" aria-label={name}>
    <div className="settings-control-copy">
      <span className="messaging-title">{name}
        <span className={`settings-sc-badge ${info.status === 'connected' ? 'connected' : 'disconnected'}`}>
          {info.status === 'connected' ? 'Connected' : info.status === 'connecting' ? 'Connecting…' : info.status === 'error' ? 'Not working' : 'Not connected'}
        </span>
      </span>
      <small>{off ? setup.steps : info.name ? `As ${info.name}.` : 'Token saved on this PC.'}</small>
      {off && <span className="messaging-links">
        <button type="button" className="settings-link-button" onClick={() => void openUrlInPreviewPanel(setup.url)}>{setup.page}</button>
        {platform === 'slack' && <button type="button" className="settings-link-button"
          onClick={() => void copyTextToClipboard(SLACK_MANIFEST).then(() => showToast('Manifest copied', 'success', 1600), () => showToast('Could not copy the manifest', 'error'))}>Copy manifest</button>}
      </span>}
      {problem && <small role="alert" className="messaging-error">{problem}</small>}
    </div>
    <div className="settings-control messaging-control">
      {off ? <form onSubmit={(event) => {
        event.preventDefault();
        if (busy || !ready) return;
        const values = [token, appToken] as const;
        setToken('');
        setAppToken('');
        void run(() => connectMessaging(platform, ...values));
      }}>
        <input type="password" autoComplete="off" aria-label={`${name} bot token`} placeholder={platform === 'slack' ? 'Bot token (xoxb-)' : 'Bot token'}
          value={token} onChange={(event) => setToken(event.target.value)} />
        {platform === 'slack' && <input type="password" autoComplete="off" aria-label="Slack app-level token" placeholder="App-level token (xapp-)"
          value={appToken} onChange={(event) => setAppToken(event.target.value)} />}
        <button type="submit" className="settings-primary" disabled={busy || !ready}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form> : <>
        {platform === 'discord' && info.accountId && <button type="button" className="settings-secondary"
          onClick={() => void openUrlInPreviewPanel(`https://discord.com/oauth2/authorize?client_id=${info.accountId}&scope=bot&permissions=68608`)}>Add to a server</button>}
        <button type="button" className="settings-sc-disconnect-btn" disabled={busy} onClick={() => void run(() => disconnectMessaging(platform))}>Disconnect</button>
      </>}
    </div>
  </div>;
}

/** Settings > Bots > Chat apps: talk to a bot from Discord, Slack or Telegram. */
export default function MessagingSettings() {
  const { platforms, links } = useStore(messagingStatus);
  const list = useStore(bots);
  const [picked, setPicked] = useState('');
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number; since: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [loadFailed, setLoadFailed] = useState(false);
  const botId = list.some((bot) => bot.id === picked) ? picked : list[0]?.id ?? '';
  const linkKey = links.map((link) => link.id).join();
  const waiting = pairing && pairing.expiresAt > now && pairing.since === linkKey ? pairing : null;

  useEffect(() => {
    const refresh = () => { setNow(Date.now()); void refreshMessaging().then(() => setLoadFailed(false), () => setLoadFailed(true)); };
    refresh();
    const timer = setInterval(refresh, 2_000);
    return () => clearInterval(timer);
  }, []);

  const attempt = (task: Promise<unknown>) => void task.catch((error) => showToast(errorText(error), 'error', 5000));
  const connected = platforms.some((item) => item.status === 'connected');
  const telegram = platforms.find((item) => item.platform === 'telegram' && item.status === 'connected')?.name;
  const options = list.map((bot) => ({ value: bot.id, label: bot.name }));

  return <section className="settings-card" data-settings-section="chat-apps">
    <h3>Chat apps</h3>
    <div className="settings-card-body">
      {!platforms.length && <div className="settings-control-row">
        <div className="settings-control-copy">
          <span>Discord, Slack and Telegram</span>
          <small role={loadFailed ? 'alert' : undefined}>{loadFailed ? 'Chat apps could not load. Close Spacron fully and open it again. If this stays, update Spacron.' : 'Loading…'}</small>
        </div>
      </div>}
      {platforms.map((info) => <PlatformRow key={info.platform} info={info} />)}
      {connected && <div className="settings-control-row user-only" role="group" aria-label="Link a channel">
        <div className="settings-control-copy">
          <span>Link a channel</span>
          <small>{!list.length ? 'Create a bot first.' : waiting
            ? <>Send <code className="messaging-code">pair {waiting.code}</code> to the bot in a direct message, or mention it with that text in a channel. Works once, for 10 minutes.{telegram && <> In a Telegram group, send <code className="messaging-code">/pair@{telegram} {waiting.code}</code> and later ask with /ask@{telegram}.</>}</>
            : 'Only you are heard there, unless you allow everyone. Works while Spacron is open.'}</small>
        </div>
        <div className="settings-control messaging-control">
          {list.length > 0 && <Dropdown menuClassName="user-only" ariaLabel="Bot for the new channel" value={botId} options={options}
            onChange={(id) => { setPicked(id); setPairing(null); }} />}
          <button type="button" className="settings-secondary" disabled={!botId}
            onClick={() => attempt(pairMessaging(botId).then((next) => { setNow(Date.now()); setPairing({ ...next, since: linkKey }); }))}>{waiting ? 'New code' : 'Get a code'}</button>
        </div>
      </div>}
      {links.map((link) => {
        const bot = list.find((item) => item.id === link.botId);
        const label = linkLabel(link);
        return <div key={link.id} className="settings-control-row user-only" role="group" aria-label={label}>
          <div className="settings-control-copy">
            <span>{label}</span>
            <small>{link.anyone
              ? `Anyone in it can use this bot${bot?.access === 'full' ? ', which can run commands on this PC without asking' : ''}.`
              : `Only ${link.userName} can use this bot.`}</small>
          </div>
          <div className="settings-control messaging-control">
            <Dropdown menuClassName="user-only" ariaLabel={`Bot for ${label}`} value={bot ? link.botId : ''}
              options={bot ? options : [{ value: '', label: 'Pick a bot' }, ...options]}
              onChange={(id) => { if (id) attempt(updateMessagingLink(link.id, { botId: id })); }} />
            <button type="button" className="settings-secondary" aria-pressed={link.anyone}
              onClick={() => attempt(updateMessagingLink(link.id, { anyone: !link.anyone }))}>{link.anyone ? 'Only me' : 'Allow everyone'}</button>
            <button type="button" className="settings-sc-disconnect-btn" onClick={() => attempt(removeMessagingLink(link.id))}>Remove</button>
          </div>
        </div>;
      })}
    </div>
  </section>;
}
