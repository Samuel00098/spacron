/**
 * Things the user asks Dash for that need no agent: open something, search the
 * web, move a window, change the sound (docs/computer-use.md). No model reads
 * the words, so only a whole sentence with one clear meaning counts. Everything
 * else, and anything the computer cannot match, goes to the agent.
 *
 * Only for the user's own typed or spoken words, never text a model wrote.
 */
import { invoke } from '@tauri-apps/api/core';

type WindowAction = 'minimize' | 'maximize' | 'left' | 'right';

export type QuickCommand =
  /** `url` when it is a known website too, for when no such app is installed. */
  | { kind: 'open'; target: string; url?: string }
  | { kind: 'url'; url: string; label: string }
  | { kind: 'folder'; target: string }
  | { kind: 'switch'; target: string }
  /** An empty target is the window in front. */
  | { kind: WindowAction; target: string }
  | { kind: 'volume_up' | 'volume_down' | 'mute' | 'unmute' }
  | { kind: 'volume_set'; amount: number }
  | { kind: 'play' | 'pause' | 'next' | 'previous' | 'lock' };

const SITES: Record<string, string> = Object.assign(Object.create(null), {
  youtube: 'https://www.youtube.com/', google: 'https://www.google.com/', gmail: 'https://mail.google.com/',
  'google drive': 'https://drive.google.com/', 'google docs': 'https://docs.google.com/', 'google calendar': 'https://calendar.google.com/',
  'google maps': 'https://maps.google.com/', github: 'https://github.com/', chatgpt: 'https://chatgpt.com/', claude: 'https://claude.ai/',
  whatsapp: 'https://web.whatsapp.com/', instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/',
  twitter: 'https://x.com/', linkedin: 'https://www.linkedin.com/', reddit: 'https://www.reddit.com/', tiktok: 'https://www.tiktok.com/',
  netflix: 'https://www.netflix.com/', amazon: 'https://www.amazon.com/', wikipedia: 'https://www.wikipedia.org/', spotify: 'https://open.spotify.com/',
});

const SEARCH: Record<string, [label: string, url: string]> = {
  google: ['Google', 'https://www.google.com/search?q='],
  youtube: ['YouTube', 'https://www.youtube.com/results?search_query='],
  wikipedia: ['Wikipedia', 'https://en.wikipedia.org/w/index.php?search='],
  amazon: ['Amazon', 'https://www.amazon.com/s?k='],
  github: ['GitHub', 'https://github.com/search?q='],
  reddit: ['Reddit', 'https://www.reddit.com/search/?q='],
};
const ENGINES = Object.keys(SEARCH).join('|');

/** Endings that are also file types (report.pdf, main.py) are left out. */
const ADDRESS = /^(?:https?:\/\/[^\s@]+|(?:[a-z\d-]+\.)+(?:com|org|net|edu|gov|io|dev|co|tv|uk|ng)(?:\/[^\s@]*)?)$/i;
/** More than one thing to do. */
const MORE_STEPS = /\b(?:then|after that|and (?:then |also )?(?:open|click|play|pick|choose|find|show|tell|send|go|get|copy|download|write|type|read|summari[sz]e|make|create|buy|add|save|give|search|look|put|watch|check|close|start|turn|use|compare|book|order|see))\b/i;
const FRONT = /^(?:it|this|that|this one|(?:this|the|the current|my|the active) (?:window|app|screen))$/;
const MUSIC = '(?:the |this |my )?(?:music|song|track|video|media|playback|audio)';

const SIMPLE: [RegExp, QuickCommand][] = [
  [/^(?:(?:turn|put) (?:the |my )?(?:volume|sound) up|(?:turn|put) up the (?:volume|sound)|(?:turn it|volume|sound) up|(?:increase|raise) the volume|(?:make it )?louder)$/, { kind: 'volume_up' }],
  [/^(?:(?:turn|put) (?:the |my )?(?:volume|sound) down|(?:turn|put) down the (?:volume|sound)|(?:turn it|volume|sound) down|(?:decrease|lower|reduce) the volume|(?:make it )?quieter)$/, { kind: 'volume_down' }],
  [/^(?:mute|mute (?:it|(?:the |my )?(?:sound|volume|audio|computer|pc|laptop))|turn (?:the )?sound off|turn off the sound)$/, { kind: 'mute' }],
  [/^(?:unmute|unmute (?:it|(?:the |my )?(?:sound|volume|audio|computer|pc|laptop))|turn (?:the )?sound on|turn on the sound)$/, { kind: 'unmute' }],
  [new RegExp(`^(?:pause|(?:pause|stop) ${MUSIC}|pause it)$`), { kind: 'pause' }],
  [new RegExp(`^(?:play|resume|(?:resume|unpause|continue) ${MUSIC}|play the music)$`), { kind: 'play' }],
  [/^(?:(?:play |go to )?(?:the )?next (?:song|track)|skip (?:(?:this|the) )?(?:song|track))$/, { kind: 'next' }],
  [/^(?:play |go (?:back )?to )?(?:the )?(?:previous|last) (?:song|track)$/, { kind: 'previous' }],
  [/^lock (?:(?:the|my|this) )?(?:computer|pc|laptop|screen)$/, { kind: 'lock' }],
];

/** The sentence without greeting, politeness and closing marks. */
function bare(text: string, name: string): string {
  let said = text.trim().replace(/[’]/g, "'").replace(/\s+/g, ' ');
  const called = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp(`^(?:(?:hey|hi|ok|okay|please|${called}|just|(?:can|could|would|will) you|i want you to|i need you to)(?=[\\s,.!]))[\\s,.!]*`, 'i');
  for (let before = ''; before !== said;) {
    before = said;
    said = said.replace(start, '').replace(/[\s,]+(?:please|for me|now|right now|thanks|thank you)[.!?]*$/i, '').replace(/[\s.!?,]+$/, '');
  }
  return said;
}

export function parseQuickCommand(text: string, name = 'Dash'): QuickCommand | null {
  if (text.length > 160 || /[\r\n]/.test(text.trim())) return null;
  const said = bare(text, name);
  const lower = said.toLowerCase();
  if (!said || MORE_STEPS.test(said)) return null;

  const simple = SIMPLE.find(([pattern]) => pattern.test(lower));
  if (simple) return simple[1];

  const level = /^(?:(?:set|turn|put|change) )?(?:the |my )?(?:volume|sound) (?:(?:up |down )?to |at )?(\d{1,3}) ?(?:%|percent)?$/.exec(lower);
  if (level) return Number(level[1]) <= 100 ? { kind: 'volume_set', amount: Number(level[1]) } : null;

  const search = new RegExp(`^(?:search|look on) (${ENGINES}) for (.+)$`, 'i').exec(said)
    ?? new RegExp(`^(google) (?!drive$|docs$|maps$|calendar$)(.+)$`, 'i').exec(said);
  if (search) return searchFor(search[1], search[2]);
  const searchOn = new RegExp(`^(?:search|look up|search up)(?: for)? (.+) (?:on|in) (${ENGINES})$`, 'i').exec(said);
  if (searchOn) return searchFor(searchOn[2], searchOn[1]);
  const web = /^search (?:the )?(?:web|internet|online) for (.+)$/i.exec(said);
  if (web) return searchFor('google', web[1]);

  const place = /^(minimi[sz]e|maximi[sz]e) (.+)$/.exec(lower);
  if (place) return { kind: place[1].startsWith('min') ? 'minimize' : 'maximize', target: windowName(place[2]) };
  const side = /^(?:snap|move|put) (.+?) (?:to|on) the (left|right)(?: (?:half|side))?(?: of (?:the|my) screen)?$/.exec(lower);
  // "Move the file to the right" is not about a window: only one that is open matches.
  if (side) return { kind: side[2] as WindowAction, target: windowName(side[1]) };
  const change = /^(?:switch|change) (?:over |back )?to (.+)$/.exec(lower);
  if (change) return FRONT.test(change[1]) ? null : { kind: 'switch', target: windowName(change[1]) };

  const open = /^(open up|open|launch|start|go to) (.+)$/i.exec(said);
  if (!open) return null;
  const address = open[2];
  if (ADDRESS.test(address)) {
    const url = /^https?:/i.test(address) ? address : `https://${address}`;
    return URL.canParse(url) ? { kind: 'url', url, label: new URL(url).hostname.replace(/^www\./, '') } : null;
  }
  const target = address.toLowerCase().replace(/^(?:the|my) /, '');
  const site = target.replace(/ (?:website|site)$/, '');
  if (site !== target || open[1].toLowerCase() === 'go to') {
    return site in SITES ? { kind: 'url', url: SITES[site], label: siteLabel(site) } : null;
  }
  const folder = /^(downloads|documents|pictures)$|^(downloads?|documents|pictures|music|videos|desktop) folder$/.exec(target);
  if (folder) return { kind: 'folder', target: (folder[1] ?? folder[2]).replace(/^download$/, 'downloads') };
  const app = target.replace(/ (?:app|application|program)$/, '');
  // An app's name is short; a longer one describes something to find.
  if (app.split(' ').length > 4 || FRONT.test(app)) return null;
  return { kind: 'open', target: app, ...(app in SITES ? { url: SITES[app] } : {}) };
}

function windowName(said: string): string {
  return FRONT.test(said) ? '' : said.replace(/^(?:the|my) /, '').replace(/ (?:window|app)$/, '');
}

function siteLabel(site: string): string {
  return SEARCH[site]?.[0] ?? site.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function searchFor(engine: string, words: string): QuickCommand | null {
  // "Search YouTube for it" needs someone who knows what "it" is.
  if (/^(?:it|this|that|them|these|those)$/i.test(words)) return null;
  const [label, url] = SEARCH[engine.toLowerCase()];
  return { kind: 'url', url: url + encodeURIComponent(words), label: `${label} for “${words}”` };
}

const native = async (action: string, target = '', amount?: number): Promise<string | null> => {
  const did = await invoke<string | null>('desktop_quick_action', { action, target, amount: amount ?? null });
  return typeof did === 'string' ? did : null;
};

/** Do it and say what was done, or null when the agent should do it after all. */
export async function runQuickCommand(command: QuickCommand): Promise<string | null> {
  switch (command.kind) {
    case 'open': {
      const app = await native('open_app', command.target);
      if (app !== null) return `Opened ${app}`;
      return command.url && await native('open_url', command.url) !== null ? `Opened ${siteLabel(command.target)}` : null;
    }
    case 'url': return await native('open_url', command.url) === null ? null
      : command.label.includes('“') ? `Searched ${command.label}` : `Opened ${command.label}`;
    case 'folder': return said(await native('open_folder', command.target), (name) => `Opened ${name}`);
    case 'switch': return said(await native('switch', command.target), (name) => `Switched to ${name}`);
    case 'minimize': return said(await native('minimize', command.target), (name) => `Minimised ${name}`);
    case 'maximize': return said(await native('maximize', command.target), (name) => `Maximised ${name}`);
    case 'left':
    case 'right': return said(await native(command.kind, command.target), (name) => `Moved ${name} to the ${command.kind}`);
    case 'volume_set': return said(await native('volume_set', '', command.amount), (now) => `Volume is at ${now}`);
    case 'volume_up':
    case 'volume_down': return said(await native(command.kind), (now) => `Volume is at ${now}`);
    case 'mute': return said(await native('mute'), () => 'Sound is off');
    case 'unmute': return said(await native('unmute'), () => 'Sound is on');
    case 'play': return said(await native('play'), () => 'Playing');
    case 'pause': return said(await native('pause'), () => 'Paused');
    case 'next': return said(await native('next'), () => 'Next one');
    case 'previous': return said(await native('previous'), () => 'Previous one');
    case 'lock': return said(await native('lock'), () => 'Locked');
  }
}

function said(result: string | null, words: (result: string) => string): string | null {
  return result === null ? null : words(result);
}
