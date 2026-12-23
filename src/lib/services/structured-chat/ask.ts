/**
 * An agent's questions as the chat shows them, whatever protocol they came in
 * on. The card collects every answer first and sends them together, so the
 * user can page back and change one.
 */
export interface AskQuestion {
  header: string | null;
  text: string;
  options: { id: string; label: string; description: string | null }[];
  /** Several options may be chosen. */
  multiple: boolean;
  /** A typed answer is accepted alongside, or instead of, the options. */
  allowOther: boolean;
  /** Optional custom placeholder for the free-text / "Other" input. */
  otherPlaceholder?: string;
}

export interface AskAttachment {
  path: string;
  name: string;
  preview?: string | null;
  isImage?: boolean;
}

export interface AskAnswer {
  optionIds: string[];
  other: string;
  attachments?: AskAttachment[];
}

function formatAttachedPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '';
  return /\s/.test(trimmed) ? `Attached file: "${trimmed}"` : `Attached file: ${trimmed}`;
}

/** The chosen labels, typed answer, and any attached file paths (for the agent). */
export function answerLabels(question: AskQuestion, answer: AskAnswer | undefined): string[] {
  if (!answer) return [];
  const labels = question.options.filter((o) => answer.optionIds.includes(o.id)).map((o) => o.label);
  const other = question.allowOther ? answer.other.trim() : '';
  const files = question.allowOther
    ? (answer.attachments ?? []).map((file) => formatAttachedPath(file.path)).filter(Boolean)
    : [];
  return [...labels, ...(other ? [other] : []), ...files];
}

/** Friendly labels for UI receipts (file basenames instead of full filesystem paths). */
export function answerDisplayLabels(question: AskQuestion, answer: AskAnswer | undefined): string[] {
  if (!answer) return [];
  const labels = question.options.filter((o) => answer.optionIds.includes(o.id)).map((o) => o.label);
  const other = question.allowOther ? answer.other.trim() : '';
  const files = question.allowOther
    ? (answer.attachments ?? []).map((file) => file.name.trim()).filter(Boolean)
    : [];
  return [...labels, ...(other ? [other] : []), ...files];
}

export function allAnswered(questions: AskQuestion[], answers: AskAnswer[] | undefined): answers is AskAnswer[] {
  return !!answers && questions.every((q, i) => answerLabels(q, answers[i]).length > 0);
}

/** The card's title in notifications and the transcript's receipt. */
export function askTitle(questions: AskQuestion[]): string {
  const more = questions.length > 1 ? ` (+${questions.length - 1} more)` : '';
  return `${questions[0]?.text ?? 'Question'}${more}`;
}
