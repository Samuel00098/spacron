/**
 * Pictures and videos a turn made, so the chat can show them instead of only
 * naming a file. They come from the media tools an agent called and from the
 * files its replies point to, and sit above the turn's last reply, where they
 * stay when the steps fold away.
 */
import { resolveChatFilePath } from './chat-markdown-links';
import type { VisualBlock } from './rendered-visuals';

export interface ChatMediaRef {
  /** A path as the agent wrote it, or an https link. */
  path: string;
  kind: 'image' | 'video';
}

interface ToolItem {
  kind: string;
  toolName?: string | null;
  toolOutput?: string | null;
  toolStatus?: string | null;
}

const IMAGE = 'png|jpe?g|gif|webp|bmp|avif';
// What the app's player can open; other formats stay a plain link.
const VIDEO = 'mp4|m4v|webm|mov';
const EXT = `(?:${IMAGE}|${VIDEO})`;
const MAX_PER_TURN = 12;

const MEDIA_TOOL = /generate_?(?:image|video)|image_?gen/i;
const SAVED = /Saved the (?:image|video) to (.+)/g;
const LINK_URL = new RegExp(`https://[^\\s"'<>()\\[\\]\`\\\\]+\\.${EXT}(?:\\?[^\\s"'<>()\\[\\]\`\\\\]*)?`, 'gi');
const ABSOLUTE = new RegExp(`(?:(?<![a-z])[a-z]:[\\\\/]|(?<![\\w.:/~\\\\-])~?/)[^\\n"'<>|*?\`()\\[\\]]*?\\.${EXT}(?![\\w-])`, 'gi');

export function mediaKind(path: string): ChatMediaRef['kind'] | null {
  const clean = path.replace(/[?#].*$/, '');
  if (new RegExp(`\\.(?:${IMAGE})$`, 'i').test(clean)) return 'image';
  return new RegExp(`\\.(?:${VIDEO})$`, 'i').test(clean) ? 'video' : null;
}

/** Where the file can be: as written, or in the folder the media tools save to. */
export function mediaCandidates(root: string | null, path: string): string[] {
  const candidates = [resolveChatFilePath(root, path)];
  if (root && !/^(?:[a-z]:|file:|~|[\\/])/i.test(path) && !/^(?:\.[\\/])?generations[\\/]/.test(path)) {
    candidates.push(resolveChatFilePath(root, `generations/${path}`));
  }
  return candidates;
}

function refs(paths: string[]): ChatMediaRef[] {
  return paths.flatMap((raw) => {
    const path = raw.trim();
    const kind = mediaKind(path);
    return kind ? [{ path, kind }] : [];
  });
}

const nameOf = (path: string): string => {
  const last = path.replace(/[?#].*$/, '').split(/[\\/]/).pop() ?? path;
  try { return decodeURIComponent(last).toLowerCase(); } catch { return last.toLowerCase(); }
};

/** The files a finished media tool saved, or the links it answered with. */
export function mediaFromTool(item: ToolItem): ChatMediaRef[] {
  if (item.kind !== 'tool' || (item.toolStatus ?? 'done') !== 'done' || !MEDIA_TOOL.test(item.toolName ?? '')) return [];
  // Some agents hand the result back as JSON, with newlines and backslashes escaped.
  const output = (item.toolOutput ?? '').replace(/\\n(?=Provider:|Revised prompt:|Skipped first:)/g, '\n').replace(/\\\\/g, '\\');
  const saved = [...output.matchAll(SAVED)].map((match) => match[1].replace(/["}\]]+.*$/, ''));
  return refs(saved.length ? saved : output.match(LINK_URL) ?? []);
}

/** Files named by full path inside a command. */
export function mediaInCommand(command: string): ChatMediaRef[] {
  return refs(command.match(ABSOLUTE) ?? []);
}

/** Media a reply points to by link, inline code or full path. Embedded pictures already show themselves. */
export function mediaFromReply(text: string): ChatMediaRef[] {
  const prose = text.replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1|$(?![\s\S]))/gm, '');
  const found: string[] = [];
  const rest = prose
    .replace(/(!?)\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))[^)]*\)/g, (_all, embed: string, wrapped?: string, plain?: string) => {
      const target = wrapped ?? plain ?? '';
      if (!embed || mediaKind(target) === 'video') found.push(decoded(target));
      return ' ';
    })
    .replace(/`([^`\n]+)`/g, (_all, code: string) => {
      // A pattern or a command is not a file.
      if (!/[*|<>{}$]/.test(code) && !/^\S+\s+\S*[\\/.-]/.test(code)) found.push(code);
      return ' ';
    });
  found.push(...(rest.match(ABSOLUTE) ?? []));
  return refs(found);
}

function decoded(target: string): string {
  if (/^https?:/i.test(target)) return target;
  try { return decodeURI(target); } catch { return target; }
}

/** What a reply embeds, as written. */
function embedTargets(text: string): string[] {
  return [...text.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))/g)].map((match) => match[1] ?? match[2]);
}

/** The pictures and videos a reply embeds itself. */
function embedsIn(text: string): ChatMediaRef[] {
  return refs(embedTargets(text).map(decoded));
}

/** What one reply points to and does not already show itself. Plain text (`plain`) shows no pictures of its own. */
export function replyMedia(text: string, plain = false): ChatMediaRef[] {
  const embeds = embedsIn(text);
  const seen = new Set(plain ? [] : embeds.filter((ref) => ref.kind === 'image').map((ref) => nameOf(ref.path)));
  return [...(plain ? embeds : []), ...mediaFromReply(text)].filter((ref) => {
    const name = nameOf(ref.path);
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  }).slice(0, MAX_PER_TURN);
}

/** Which block shows which media: the turn's last reply, or its last activity while there is none. */
export function turnMedia(blocks: VisualBlock[]): Map<string, ChatMediaRef[]> {
  const out = new Map<string, ChatMediaRef[]>();
  let turn: VisualBlock[] = [];
  const close = () => {
    const replies = turn.flatMap((block) => (block.type === 'assistant' && 'item' in block ? [block.item] : []));
    const last = replies[replies.length - 1];
    const shown = new Set(last ? embedsIn(last.text).filter((ref) => ref.kind === 'image').map((ref) => nameOf(ref.path)) : []);
    const found = new Map<string, ChatMediaRef>();
    const add = (media: ChatMediaRef[]) => {
      for (const ref of media) {
        const name = nameOf(ref.path);
        if (!shown.has(name) && !found.has(name) && found.size < MAX_PER_TURN) found.set(name, ref);
      }
    };
    // The tool's own path first: it is the exact one.
    for (const block of turn) if ('items' in block) add(block.items.flatMap(mediaFromTool));
    // Earlier replies fold away, and would take their pictures with them.
    for (const reply of replies.slice(0, -1)) add(embedsIn(reply.text));
    if (last) add(mediaFromReply(last.text));
    const activity = [...turn].reverse().find((block) => 'items' in block);
    const key = last?.id ?? (activity && 'items' in activity ? activity.id : null);
    if (found.size && key) out.set(key, [...found.values()]);
    turn = [];
  };
  for (const block of blocks) {
    if (block.type === 'user') close();
    else turn.push(block);
  }
  close();
  return out;
}

/**
 * The same media for a plain list of chat items (the phone's history), by the id
 * of the item that shows it, and every file those items may ask to load.
 */
export function mediaByItem(items: { id: string; kind: string; text: string; toolName?: string | null; toolOutput?: string | null; toolStatus?: string | null }[]) {
  const blocks: VisualBlock[] = [];
  const files = new Set<string>();
  let steps: typeof items = [];
  const flush = () => {
    // The newest step carries it, so it stays put in a growing strip.
    if (steps.length) blocks.push({ type: 'activity', id: steps[steps.length - 1].id, items: steps });
    steps = [];
  };
  for (const item of items) {
    if (item.kind === 'tool') { steps.push(item); continue; }
    const type = item.kind === 'user' || item.kind === 'command' ? 'user'
      : item.kind === 'assistant' || item.kind === 'progress' ? 'assistant' : null;
    if (!type) continue;
    flush();
    blocks.push({ type, item });
    if (type === 'assistant' && item.text.includes('![')) for (const target of embedTargets(item.text)) files.add(target).add(decoded(target));
  }
  flush();
  const media = turnMedia(blocks);
  for (const list of media.values()) for (const ref of list) files.add(ref.path);
  return { media, files };
}
