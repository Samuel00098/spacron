import { questionBlock } from '../../../../mobile/shared/questionBlock';
/**
 * Turns plain-text delegation / workspace prompts from any structured chat
 * agent (Claude, Codex, Grok, OpenCode, Antigravity, Cursor, Copilot, Kimi,
 * Hermes, OMP, Pi) into an interactive `AskCard`.
 *
 * Agents often ask for the task and Spacron's workspace choice (`new_worktree`,
 * `main`, `existing`) in plain text before calling `spawn_agent` or
 * `delegate_task`, especially when their protocol has no free-text question
 * tool. Detecting that structured prompt once the turn settles lets every
 * structured chat agent open the same clickable Question Card above the
 * composer, with zero false positives on ordinary prose.
 */
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { answerLabels, type AskAnswer, type AskQuestion } from './ask';

type WorkspaceKey = 'new_worktree' | 'main' | 'existing';

const DEFAULT_WORKSPACE_OPTIONS: Record<WorkspaceKey, { id: string; label: string; description: string }> = {
  new_worktree: {
    id: 'new_worktree',
    label: 'New isolated worktree (new_worktree)',
    description: 'Fresh git worktree on its own branch (safest; changes can be reviewed and merged back)',
  },
  main: {
    id: 'main',
    label: 'Main checkout (main)',
    description: 'Shared working tree directly on the current branch',
  },
  existing: {
    id: 'existing',
    label: 'Existing worktree (existing)',
    description: 'Specify the worktree name, branch, or path',
  },
};

const WORKSPACE_ORDER: WorkspaceKey[] = ['new_worktree', 'main', 'existing'];

/** Strip markdown emphasis, code ticks, and leading list/number prefixes. */
function cleanLine(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:[-*•–—]\s+|\d+[.)]\s+|[a-zA-Z][.)]\s+)/, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`/g, '')
    .trim();
}

/** Identify which canonical Spacron workspace option a line describes, if any. */
function workspaceOptionKey(text: string): WorkspaceKey | null {
  const lower = text.toLowerCase();
  if (/\bnew_worktree\b/.test(lower) || /\bnew\s+(?:isolated\s+)?(?:git\s+)?worktrees?\b/.test(lower) || /\bisolated\s+(?:git\s+)?worktrees?\b/.test(lower)) {
    return 'new_worktree';
  }
  if (/\bexisting\s+worktrees?\b/.test(lower) || /\(\s*existing\s*\)/.test(lower) || /^existing\b/.test(lower)) {
    return 'existing';
  }
  if (/\bmain\s+checkout\b/.test(lower) || /\(\s*main\s*\)/.test(lower) || /^main\b/.test(lower)) {
    return 'main';
  }
  return null;
}

/** Split `"Label — description"` / `"Label: description"` into label + description. */
function parseOptionLine(cleaned: string, key: WorkspaceKey): { id: string; label: string; description: string | null } {
  const dash = cleaned.match(/^(.{2,64}?)\s+(?:—|–|-)\s+(.+)$/);
  if (dash) {
    return { id: key, label: dash[1].trim(), description: dash[2].trim() };
  }
  const colon = cleaned.match(/^(.{2,64}?):\s+(.+)$/);
  if (colon) {
    return { id: key, label: colon[1].trim(), description: colon[2].trim() };
  }
  return {
    id: key,
    label: cleaned || DEFAULT_WORKSPACE_OPTIONS[key].label,
    description: DEFAULT_WORKSPACE_OPTIONS[key].description,
  };
}

/** Infer a short header chip for a companion question. */
function headerForQuestion(question: string): string | null {
  const lower = question.toLowerCase();
  if (/\b(workspace|worktree|checkout|where should|where do you want)\b/.test(lower)) return 'Workspace';
  if (/\b(task|prompt|goal|do you want .* to do|give .+ to do|should i give)\b/.test(lower)) return 'Task';
  if (/\b(agent|preset|model|cli)\b/.test(lower)) return 'Agent';
  if (/\b(file|files|scope)\b/.test(lower)) return 'Files';
  if (/\b(name)\b/.test(lower)) return 'Name';
  return null;
}

function isWorkspaceQuestion(question: string): boolean {
  return /\b(workspace|worktree|checkout|where\s+(?:should|would|do\s+you\s+want))\b/i.test(question);
}

/**
 * Remove fenced code blocks so code examples mentioning `new_worktree` / `main`
 * never trigger a question card.
 */
function stripCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '');
}

/** Parse a generic bulleted/numbered option line (`- Label — description` or `- Label: description`). */
function parseGenericOptionLine(cleaned: string, index: number): { id: string; label: string; description: string | null } {
  const dash = cleaned.match(/^(.{1,64}?)\s+(?:—|–|-)\s+(.+)$/);
  if (dash) {
    return { id: String(index), label: dash[1].trim(), description: dash[2].trim() };
  }
  const colon = cleaned.match(/^(.{1,64}?):\s+(.+)$/);
  if (colon) {
    return { id: String(index), label: colon[1].trim(), description: colon[2].trim() };
  }
  return { id: String(index), label: cleaned, description: null };
}

/**
 * Fallback detector for explicit follow-up choice prompts (for example, after
 * choosing "Existing worktree", the agent asks "Which existing worktree should
 * Grok use?" followed by a short bulleted/numbered list of options).
 *
 * Strictly gated so ordinary bulleted explanations never open a card:
 * - The prompt must end with a question line asking the user to choose/pick,
 *   followed ONLY by 2–6 concise bulleted/numbered options (no trailing prose).
 */
function extractFollowUpChoiceQuestion(prose: string): AskQuestion[] | null {
  const lines = prose.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 3) return null;

  // Walk backwards from the end collecting consecutive bulleted/numbered option lines.
  const bulletRe = /^(?:[-*•–—]\s+|\d+[.)]\s+|[a-zA-Z][.)]\s+)/;
  const optionLines: string[] = [];
  let cursor = lines.length - 1;
  while (cursor >= 0 && bulletRe.test(lines[cursor])) {
    const cleaned = cleanLine(lines[cursor]);
    if (!cleaned || cleaned.length > 140 || cleaned.endsWith('?')) return null;
    optionLines.unshift(cleaned);
    cursor -= 1;
  }

  if (optionLines.length < 2 || optionLines.length > 6 || cursor < 0) return null;

  const questionLine = cleanLine(lines[cursor]);
  if (!questionLine.endsWith('?') || questionLine.length > 220) return null;

  // Require explicit choice phrasing so general bullet lists + rhetorical questions don't match.
  const asksToChoose = /\b(which|choose|pick|select|prefer|would you like|should i|want me to|what (?:agent|model|worktree|branch|option|approach|mode|workspace))\b/i.test(questionLine);
  if (!asksToChoose) return null;

  return [{
    header: headerForQuestion(questionLine),
    text: questionLine,
    options: optionLines.map((line, i) => parseGenericOptionLine(line, i)),
    multiple: false,
    allowOther: true,
  }];
}

/**
 * Extract interactive `AskQuestion[]` from a finished assistant message when it
 * is asking the user to choose a Spacron delegation workspace (optionally
 * alongside companion questions like "What task should I give Grok?"), or when
 * it ends with an explicit short follow-up choice question.
 */
export function extractTextQuestions(text: string): AskQuestion[] | null {
  const prose = stripCodeBlocks(text).trim();
  if (!prose) return null;

  // Prefer canonical workspace options when the agent names at least two.
  const lowerAll = prose.toLowerCase();
  const hasNew = /\bnew_worktree\b|\bnew\s+(?:isolated\s+)?(?:git\s+)?worktrees?\b|\bisolated\s+(?:git\s+)?worktrees?\b/.test(lowerAll);
  const hasMain = /\bmain\s+checkout\b|\(\s*main\s*\)|\bmain\b[^\n]{0,40}\b(?:shared|working\s+tree|current\s+branch|checkout)\b|\bnew_worktree\b[^\n]{0,30}\bmain\b/.test(lowerAll);
  const hasExisting = /\bexisting\s+worktrees?\b|\(\s*existing\s*\)/.test(lowerAll);
  const workspaceHits = Number(hasNew) + Number(hasMain) + Number(hasExisting);
  if (workspaceHits < 2) {
    return extractFollowUpChoiceQuestion(prose);
  }

  // Must actually be asking the user something (a question mark or prompt lead-in).
  const asksUser = prose.includes('?') || /\b(let me know|choose|pick|select|which workspace|where should|before i launch)\b/i.test(prose);
  if (!asksUser) return null;

  const lines = prose.split(/\r?\n/);
  const questionEntries: Array<{ text: string; isWorkspace: boolean }> = [];
  const parsedOptions = new Map<WorkspaceKey, { id: string; label: string; description: string | null }>();

  for (const raw of lines) {
    const cleaned = cleanLine(raw);
    if (!cleaned) continue;

    // A line ending in `?` is a question (unless it is clearly a long paragraph).
    if (cleaned.endsWith('?') && cleaned.length <= 220) {
      // If a lead-in and question sit on one line ("Before I launch it, which workspace?"), keep it clean.
      const ws = isWorkspaceQuestion(cleaned);
      if (!questionEntries.some((q) => q.text.toLowerCase() === cleaned.toLowerCase())) {
        questionEntries.push({ text: cleaned, isWorkspace: ws });
      }
      continue;
    }

    // Check if this line is one of the workspace option descriptions.
    const key = workspaceOptionKey(cleaned);
    if (key && !parsedOptions.has(key) && cleaned.length <= 240) {
      // Avoid mistaking a single inline sentence naming all three options for one option line.
      const inlineCount =
        Number(/\bnew_worktree\b|\bnew\s+(?:isolated\s+)?(?:git\s+)?worktrees?\b/i.test(cleaned)) +
        Number(/\bmain\s+checkout\b|\(\s*main\s*\)/i.test(cleaned)) +
        Number(/\bexisting\s+worktrees?\b|\(\s*existing\s*\)/i.test(cleaned));
      if (inlineCount === 1) {
        parsedOptions.set(key, parseOptionLine(cleaned, key));
      }
    }
  }

  // Build ordered workspace options (use parsed lines when available, otherwise canonical defaults).
  const workspaceOptions = WORKSPACE_ORDER
    .filter((key) => parsedOptions.has(key) || (key === 'new_worktree' && hasNew) || (key === 'main' && hasMain) || (key === 'existing' && hasExisting))
    .map((key) => parsedOptions.get(key) ?? DEFAULT_WORKSPACE_OPTIONS[key]);

  if (workspaceOptions.length < 2) return null;

  // Ensure there is a workspace question even if the agent wrote "Choose a workspace:" without `?`.
  if (!questionEntries.some((q) => q.isWorkspace)) {
    questionEntries.push({ text: 'Which workspace should it run in?', isWorkspace: true });
  }

  const questions: AskQuestion[] = [];
  for (const entry of questionEntries.slice(0, 4)) {
    if (entry.isWorkspace) {
      questions.push({
        header: 'Workspace',
        text: entry.text,
        options: workspaceOptions,
        multiple: false,
        allowOther: true,
        otherPlaceholder: 'Other (or enter existing worktree name, branch, or path)',
      });
    } else {
      const header = headerForQuestion(entry.text);
      questions.push({
        header,
        text: entry.text,
        options: [],
        multiple: false,
        allowOther: true,
        otherPlaceholder: header === 'Task' ? 'Describe the task…' : 'Write your answer…',
      });
    }
  }

  return questions.length ? questions : null;
}

/**
 * Inspect the latest finished assistant turn in `items` and return an
 * `AskCard` payload if the agent ended by asking for delegation/workspace input.
 * Returns `null` if the user has already replied after the assistant message.
 */
export function trailingAssistantTextAsk(
  items: readonly TerminalChatItem[],
): { id: string; key: string; questions: AskQuestion[] } | null {
  const trailing: TerminalChatItem[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'user' || item.kind === 'command') break;
    if (item.kind === 'assistant' && item.text.trim()) {
      trailing.unshift(item);
    } else if (item.kind === 'tool' && trailing.length > 0) {
      const latest = trailing.map((row) => row.text.trim()).join('\n\n');
      if (extractTextQuestions(latest)
        || !/\b(?:question|options?|choices?)\s+above\b/i.test(latest)) break;
      // An agent may issue a reminder after a tool call. Keep looking for
      // the referenced question within this user turn.
      trailing.length = 0;
    }
  }
  if (!trailing.length) return null;
  const combined = trailing.map((item) => item.text.trim()).join('\n\n');
  const questions = extractTextQuestions(combined);
  if (!questions) return null;
  const id = trailing[trailing.length - 1].id;
  // Combine message id + question signature so an answered/skipped question
  // never repeats, while a new follow-up question always mounts a fresh card
  // even if a provider reuses an item id.
  const key = `${id}::${questions.map((q) => q.text).join('|')}`;
  return { id, key, questions };
}

const GENERIC_GREETING_QUESTION = /^(?:how\s+can\s+i\s+help|what\s+can\s+i\s+help|what\s+would\s+you\s+like\s+(?:to\s+work\s+on|me\s+to\s+help\s+with)|anything\s+else\b|is\s+there\s+anything\s+else\b)/i;
const YES_NO_LEAD = /^(?:would\s+you\s+like|do\s+you\s+want|should\s+(?:i|we)|can\s+i|may\s+i|want\s+me\s+to|shall\s+(?:i|we)|ready\s+(?:for\s+me\s+)?to|proceed\s+with|sound\s+good|does\s+that\s+(?:work|look|sound)|is\s+that\s+(?:ok|okay|good))\b/i;

/**
 * Broad detector for questions asked at the end of an assistant response so
 * users can answer directly inline inside the response bubble and keep the
 * conversation flowing (covers delegation/choice cards, numbered questions,
 * Yes/No confirmations, and direct open questions, while ignoring code blocks
 * and empty greetings).
 */
export function extractResponseQuestions(text: string): AskQuestion[] | null {
  const structured = extractTextQuestions(text);
  if (structured) return structured;
  const block = questionBlock(text);
  if (!block || !block.questions.length) return null;
  if (block.questions.length === 1 && GENERIC_GREETING_QUESTION.test(block.questions[0].text.trim())) {
    return null;
  }
  return block.questions.slice(0, 6).map((q) => {
    const header = q.header ?? headerForQuestion(q.text);
    if (q.options.length > 0) return { ...q, header };
    const trimmed = q.text.trim();
    const isYesNo = YES_NO_LEAD.test(trimmed) && !/\bor\b/i.test(trimmed);
    if (isYesNo) {
      return {
        ...q,
        header,
        options: [
          { id: 'yes', label: 'Yes', description: null },
          { id: 'no', label: 'No', description: null },
        ],
        allowOther: true,
        otherPlaceholder: 'Or write a custom answer…',
      };
    }
    return { ...q, header, allowOther: true, otherPlaceholder: 'Write your answer…' };
  });
}

/**
 * Detect a trailing assistant response question so the chat can render an
 * inline answer box directly inside that response bubble.
 */
export function trailingResponseQuestion(
  items: readonly TerminalChatItem[],
): { id: string; key: string; questions: AskQuestion[]; structured: boolean } | null {
  const strict = trailingAssistantTextAsk(items);
  if (strict) return { ...strict, structured: true };
  let lastAssistant: TerminalChatItem | null = null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'user' || item.kind === 'command') break;
    if (item.kind === 'assistant' && item.text.trim()) {
      lastAssistant = item;
      break;
    }
  }
  if (!lastAssistant) return null;
  const questions = extractResponseQuestions(lastAssistant.text);
  if (!questions) return null;
  const key = `${lastAssistant.id}::${questions.map((q) => q.text).join('|')}`;
  return { id: lastAssistant.id, key, questions, structured: false };
}

/** Format submitted card answers as a clear reply message to the agent. */
export function formatTextAskReply(questions: AskQuestion[], answers: AskAnswer[]): string {
  const lines = questions
    .map((q, i) => ({ question: q.text, answer: answerLabels(q, answers[i]).join(', ') }))
    .filter((row) => row.answer.length > 0);
  if (!lines.length) return '';
  if (lines.length === 1) return lines[0].answer;
  return lines.map((row) => `${row.question} ${row.answer}`).join('\n');
}

/**
 * While a plain-text `AskCard` is open for a trailing assistant message, strip
 * the duplicated question & option lines from that message bubble (keeping any
 * short intro sentence before the questions, or returning `""` if the whole
 * message was just the questions). Matches Codex's clean card-only look.
 */
export function stripTextAskBlock(text: string): string {
  const block = questionBlock(text);
  if (block) return block.intro;
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const raw of lines) {
    const cleaned = cleanLine(raw);
    if (!cleaned) {
      if (kept.length) kept.push(raw);
      continue;
    }
    // Stop at the first question line, option line, or "Before I launch, let me know:" lead-in.
    if (
      cleaned.endsWith('?')
      || workspaceOptionKey(cleaned) !== null
      || /(?:before i (?:launch|start|delegate)|let me know|please (?:confirm|choose|select|pick)):?$/i.test(cleaned)
    ) {
      break;
    }
    kept.push(raw);
  }
  return kept.join('\n').trim();
}

/** A settled bot or Chat Mode reply, scoped to its conversation and message. */
export function replyPrompt(id: string, text: string) {
  const questions = extractTextQuestions(text);
  if (!questions) return null;
  return { key: JSON.stringify([id, questions]), questions, intro: stripTextAskBlock(text) };
}

/** Keep a native tool question or a detected prompt in the dock only once. */
export function withoutPanelPrompt(
  items: TerminalChatItem[],
  prompt: ReturnType<typeof trailingAssistantTextAsk>,
  native?: AskQuestion[],
): TerminalChatItem[] {
  if (!prompt && !native?.length) return items;
  const visible = [...items];
  let found = false;
  for (let i = visible.length - 1; i >= 0; i--) {
    const item = visible[i];
    if (item.kind === 'user' || item.kind === 'command') break;
    if (item.kind !== 'assistant') continue;
    if (prompt && !found && item.id !== prompt.id) continue;
    const questions = native ?? prompt?.questions ?? [];
    const matches = questions.some(q => item.text.includes(q.text));
    if (!matches && (found || !prompt)) break;
    const text = stripTextAskBlock(item.text);
    if (text) visible[i] = { ...item, text };
    else visible.splice(i, 1);
    found = true;
    if (text) break;
  }
  return visible;
}
