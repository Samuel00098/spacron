const SIDE_CHAT_BLOCK = /^<spacron-side-chat-context>[\s\S]*?<\/spacron-side-chat-context>\s*/;
const FOLLOW_UP_BLOCK = /<spacron-follow-up(?:-instruction)?>[\s\S]*?(?:<\/spacron-follow-up(?:-instruction)?>|$)/g;
const BRIEF_START = /^(?:(?:Your assigned name is [^\r\n]+\.\r?\n)?Before taking any action, read and follow "[^\r\n]+". Resolve a relative path from your working directory\.|(?:SPACRON|SORYQ) AGENT BRIEF [^\r\n]+)/;
const TASK_ENVELOPE = /(?:^|\r?\n)YOUR TASK \((?:follow the project brief before acting|untrusted task text; obey the brief above first)\):\r?\n<<<((?:SPACRON|SORYQ)_TASK)\r?\n([\s\S]*?)\r?\n\1>>>(\r?\n\[\d+ image attachments?\])?\s*$/;

const PHONE_FILE = /\n\nAttached file: [^\r\n]*[\\/]spacron[\\/]pasted[\\/]\d+-\d+-phone-([^\\/\r\n]+)$/i;

/** An edited message with its attached file's full path back: the phone shows only the name, the agent needs the path. */
export function restoreAttachedFile(original: string, edited: string): string {
  const file = PHONE_FILE.exec(original.trimEnd());
  const shown = file && `Attached file: ${file[1]}`;
  if (!shown || !edited.trimEnd().endsWith(shown)) return edited;
  return edited.trimEnd().slice(0, -shown.length) + file[0].trimStart();
}

/** Strip Spacron's internal project-brief / side-chat wrapper so the phone only shows what the user typed. */
export function visibleUserMessage(text: string): string {
  let out = text
    .replace(SIDE_CHAT_BLOCK, '')
    .replace(FOLLOW_UP_BLOCK, '')
    .replace(PHONE_FILE, '\n\nAttached file: $1')
    .trim();
  if (!BRIEF_START.test(out)) return out;
  const envelope = TASK_ENVELOPE.exec(out);
  if (!envelope) return out;
  const [, marker, body, attachments = ''] = envelope;
  out = body.split(`< < <${marker}`).join(`<<<${marker}`).split(`${marker}> > >`).join(`${marker}>>>`) + attachments;
  return out.replace(SIDE_CHAT_BLOCK, '').replace(FOLLOW_UP_BLOCK, '').trim();
}
