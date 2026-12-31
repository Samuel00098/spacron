/**
 * Bots on Discord, Slack and Telegram (Settings > Bots > Chat apps).
 *
 * The app's backend holds the connections and decides who may speak to a bot
 * (`src-tauri/src/commands/messaging.rs`). This side takes the messages it let
 * through, runs the bot, and sends the answer back to the same channel.
 */
import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { bots, fetchBotLog, refreshBotState, runBotNow, runsFor, type Bot, type BotRun } from '$lib/services/bots/bots';
import { stripFollowUp } from '$lib/services/follow-up-suggestions';

export type MessagingPlatform = 'discord' | 'slack' | 'telegram';

export interface MessagingLink {
  id: string;
  platform: MessagingPlatform;
  chatId: string;
  chatName: string;
  userId: string;
  userName: string;
  botId: string;
  /** Everyone in the channel may use the bot, not only who linked it. */
  anyone: boolean;
  createdAt: number;
}

export interface MessagingPlatformStatus {
  platform: MessagingPlatform;
  status: 'off' | 'connecting' | 'connected' | 'error';
  name: string | null;
  accountId: string | null;
  error: string | null;
}

export interface MessagingStatus { platforms: MessagingPlatformStatus[]; links: MessagingLink[] }

interface IncomingMessage {
  linkId: string;
  botId: string;
  platform: MessagingPlatform;
  userName: string;
  text: string;
  messageId: string;
  thread: string | null;
  linkedAt: number;
}

export const PLATFORM_NAMES: Record<MessagingPlatform, string> = { discord: 'Discord', slack: 'Slack', telegram: 'Telegram' };

const TAKE_MS = 2_000;
const RUN_POLL_MS = 4_000;
/** The longest a message waits for the bot to finish something else. */
const BUSY_WAIT_MS = 15 * 60_000;

export const messagingStatus = writable<MessagingStatus>({ platforms: [], links: [] });

async function change(command: string, args?: Record<string, unknown>): Promise<MessagingStatus> {
  const status = await invoke<MessagingStatus>(command, args);
  // Open chats read this, so an unchanged answer must not redraw them.
  if (JSON.stringify(status) !== JSON.stringify(get(messagingStatus))) messagingStatus.set(status);
  return status;
}

export const refreshMessaging = () => change('messaging_status');
export const connectMessaging = (platform: MessagingPlatform, token: string, appToken = '') =>
  change('messaging_connect', { platform, token, appToken });
export const disconnectMessaging = (platform: MessagingPlatform) => change('messaging_disconnect', { platform });
export const updateMessagingLink = (id: string, patch: { botId?: string; anyone?: boolean }) =>
  change('messaging_update_link', { id, ...patch });
export const removeMessagingLink = (id: string) => change('messaging_remove_link', { id });
export const pairMessaging = (botId: string) =>
  invoke<{ code: string; botId: string; expiresAt: number }>('messaging_pair', { botId });
export const sendToChannel = (linkId: string, text: string, thread: string | null = null) =>
  invoke<void>('messaging_send', { linkId, thread, text });

export function linkLabel(link: Pick<MessagingLink, 'chatName' | 'platform'>): string {
  return `${link.chatName} on ${PLATFORM_NAMES[link.platform]}`;
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function runOf(bot: Bot, runId: string): Promise<BotRun | undefined> {
  return runsFor(await refreshBotState(), bot).find((run) => run.id === runId);
}

/** One run at a time per bot: let one the user or a schedule started finish. */
async function waitUntilFree(bot: Bot): Promise<void> {
  const until = Date.now() + BUSY_WAIT_MS;
  while (Date.now() < until && runsFor(await refreshBotState(), bot).some((run) => run.status === 'running')) {
    await pause(RUN_POLL_MS);
  }
}

/** Cards and other parts only Spacron can draw. */
const plainReply = (text: string) => stripFollowUp(text).replace(/^::spacron-.*$/gm, '').trim();

async function answer(message: IncomingMessage): Promise<string> {
  const working = (first: boolean) =>
    void invoke('messaging_working', { linkId: message.linkId, messageId: message.messageId, first }).catch(() => {});
  working(true);
  const bot = get(bots).find((item) => item.id === message.botId);
  if (!bot) return 'This channel’s bot was deleted. Pick another one in Spacron.';
  await waitUntilFree(bot);
  const runId = await runBotNow(
    bot.id,
    `[From ${message.userName} on ${PLATFORM_NAMES[message.platform]}] ${message.text}`,
    [],
    // What was said in the bot's chat before the channel was linked stays there.
    message.linkedAt,
  );
  let missing = 0;
  for (;;) {
    await pause(RUN_POLL_MS);
    // One failed look (a box reconnecting) is not the end of the run.
    const run = await runOf(bot, runId).catch(() => undefined);
    if (!run) {
      if (++missing > 15) throw new Error('The run could not be found.');
      continue;
    }
    missing = 0;
    if (run.status === 'running') {
      working(false);
      continue;
    }
    if (run.status === 'stopped') return 'Stopped in Spacron.';
    if (run.status !== 'completed') throw new Error(run.detail ?? run.status);
    const log = await fetchBotLog(bot, runId);
    return plainReply(log.reply ?? log.text) || 'Done. There is no text to show here.';
  }
}

async function handle(message: IncomingMessage): Promise<void> {
  let text: string;
  try {
    text = await answer(message);
  } catch (error) {
    // Details can hold paths and account names, so they stay in the app.
    console.warn('A bot could not answer a message', error);
    text = 'I could not finish that. Open the bot in Spacron to see why.';
  }
  await sendToChannel(message.linkId, text, message.thread).catch((error) => console.warn('Could not send a bot’s answer', error));
}

let stop: (() => void) | null = null;

/** Connect saved chat apps and answer their messages. Safe to call more than once. */
export function startMessaging(): () => void {
  if (stop) return stop;
  const queues = new Map<string, Promise<void>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const tick = async () => {
    try {
      // A channel can be linked at any moment while a chat app is connected.
      if (get(messagingStatus).platforms.some((item) => item.status !== 'off') && (await refreshMessaging()).links.length) {
        for (const message of await invoke<IncomingMessage[]>('messaging_take')) {
          const before = queues.get(message.botId) ?? Promise.resolve();
          queues.set(message.botId, before.then(() => handle(message)));
        }
      }
    } catch (error) {
      console.warn('Could not read messages for bots', error);
    }
    if (!stopped) timer = setTimeout(() => void tick(), TAKE_MS);
  };
  void change('messaging_start').catch((error) => console.warn('Could not connect chat apps', error)).then(() => {
    if (!stopped) void tick();
  });
  stop = () => {
    stopped = true;
    clearTimeout(timer);
    stop = null;
  };
  return stop;
}
