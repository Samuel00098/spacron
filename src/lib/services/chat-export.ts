import { invoke } from '@tauri-apps/api/core';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { redactKeys } from '$lib/services/pasted-keys';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { splitReply } from '$lib/components/terminal/ChatVisual';

/** Save a chat as a document someone else can read: what was asked and answered, without keys. */

export type ChatExportFormat = 'html' | 'md';

export interface ChatExportInput {
  items: readonly TerminalChatItem[];
  agentName: string;
  /** The project folder; only its name is written, since the full path names the user. */
  root: string | null;
  /** Older messages exist that this view has not loaded. */
  truncated?: boolean;
  now?: Date;
}

interface Entry {
  who: string;
  user: boolean;
  time: string;
  text: string;
}

function messageText(item: TerminalChatItem): string {
  const images = item.images?.length ?? 0;
  const text = item.kind === 'user'
    ? (images ? item.text.replace(/\[Image #\d+\]\s*/g, '') : item.text)
    // A chart lives in a separate file, so its title stands in for it.
    : splitReply(item.text).map((part) => part.type === 'text' ? part.text : `*[Chart: ${part.visual.title ?? part.visual.file}]*`).join('\n\n');
  const note = images ? `*[${images} ${images === 1 ? 'picture' : 'pictures'} attached]*` : '';
  return redactKeys([text.trim(), note].filter(Boolean).join('\n\n'));
}

function entries({ items, agentName }: ChatExportInput): Entry[] {
  return items
    .filter((item) => item.kind === 'user' || item.kind === 'assistant' || item.kind === 'notice')
    .map((item) => {
      const at = item.time ? new Date(item.time) : null;
      return {
        who: item.kind === 'user' ? 'You' : item.kind === 'notice' ? 'Note' : agentName,
        user: item.kind === 'user',
        time: at && !Number.isNaN(at.getTime()) ? at.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '',
        text: messageText(item),
      };
    })
    .filter((entry) => entry.text);
}

const folderName = (root: string | null) => root?.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

function facts(input: ChatExportInput): string[] {
  const project = folderName(input.root);
  return [
    `${project ? `Project: ${project}. ` : ''}Exported ${(input.now ?? new Date()).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`,
    'API keys were removed. The agent\'s private reasoning and tool output are not included.',
    ...(input.truncated ? ['This chat is long: its oldest messages are not in this file.'] : []),
  ];
}

export function chatToMarkdown(input: ChatExportInput): string {
  const head = [`# Chat with ${input.agentName}`, ...facts(input).map((fact) => `_${fact}_`)];
  const body = entries(input).map((entry) => `## ${entry.who}${entry.time ? ` (${entry.time})` : ''}\n\n${entry.text}`);
  return `${[...head, ...body].join('\n\n')}\n`;
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);

const STYLE = `
:root{color-scheme:light dark;--text:#1d1d1f;--muted:#6b6b70;--line:#e3e3e6;--soft:#f4f4f6;--page:#fff}
@media(prefers-color-scheme:dark){:root{--text:#ececee;--muted:#9a9aa0;--line:#33333a;--soft:#232327;--page:#18181b}}
body{margin:0;background:var(--page);color:var(--text);font:16px/1.6 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:48px 20px 80px}
h1{font-size:26px;line-height:1.25;margin:0 0 12px}
.facts{color:var(--muted);font-size:14px;margin:0 0 4px}
article{margin-top:32px;overflow-wrap:anywhere}
article.you{background:var(--soft);border-radius:12px;padding:14px 18px}
header{font-size:14px;font-weight:600;margin-bottom:6px}
header time{color:var(--muted);font-weight:400;margin-left:8px}
article h1,article h2,article h3{font-size:18px;margin:20px 0 8px}
pre{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow-x:auto}
code{font:14px/1.5 ui-monospace,Consolas,monospace}
table{border-collapse:collapse;display:block;overflow-x:auto}th,td{border:1px solid var(--line);padding:6px 10px;text-align:left}
a{color:inherit}
@media print{main{padding:0}pre{white-space:pre-wrap}}`;

export function chatToHtml(input: ChatExportInput): string {
  const articles = entries(input).map((entry) => {
    // What the user typed is shown as typed; replies are Markdown.
    const body = DOMPurify.sanitize(
      marked.parse(entry.user ? escapeHtml(entry.text) : entry.text, { async: false, gfm: true, breaks: entry.user }),
      { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style', 'id', 'class'] },
    );
    return `<article${entry.user ? ' class="you"' : ''}><header>${escapeHtml(entry.who)}${entry.time ? `<time>${escapeHtml(entry.time)}</time>` : ''}</header>${body}</article>`;
  });
  const title = `Chat with ${escapeHtml(input.agentName)}`;
  // The policy keeps a picture linked in a reply from calling out when the file is opened.
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${title}</title><style>${STYLE}</style></head>
<body><main><h1>${title}</h1>${facts(input).map((fact) => `<p class="facts">${escapeHtml(fact)}</p>`).join('')}
${articles.join('\n')}
</main></body></html>
`;
}

export function chatExportFilename(input: ChatExportInput, format: ChatExportFormat): string {
  const now = input.now ?? new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  const subject = [folderName(input.root), input.agentName].filter(Boolean).join(' ').replace(/[^\p{L}\p{N} _-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `Chat ${subject ? `${subject} ` : ''}${day}.${format}`;
}

/** Write the export to the user's Documents folder and return its path. Nothing is replaced. */
export async function exportChat(input: ChatExportInput, format: ChatExportFormat): Promise<string> {
  if (!entries(input).length) throw new Error('There are no messages to export yet.');
  return invoke<string>('save_document_file', {
    filename: chatExportFilename(input, format),
    content: format === 'html' ? chatToHtml(input) : chatToMarkdown(input),
  });
}
