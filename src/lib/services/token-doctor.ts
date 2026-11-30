/** What `token_doctor_report` returns (commands/token_doctor.rs). */
export interface DoctorSession {
  id: string;
  agent: 'claude' | 'codex';
  project: string;
  model: string;
  effort: string;
  lastActiveMs: number;
  replies: number;
  totalTokens: number;
  cachedTokens: number;
  outputTokens: number;
  startContext: number;
  peakContext: number;
  bigOutputs: number;
  toolOutputChars: number;
}

export interface DoctorReport {
  days: number;
  agents: Array<{ agent: 'claude' | 'codex'; sessions: number; totalTokens: number }>;
  sessions: DoctorSession[];
}

export function shortTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/**
 * Why a session cost what it did, as things the user can act on. The
 * thresholds are judgement calls for a small plan, not vendor limits.
 */
export function diagnose(s: DoctorSession): string[] {
  const out: string[] = [];
  if (s.startContext >= 30_000) {
    out.push(`Carried ${shortTokens(s.startContext)} tokens before the first reply. Turn off MCP servers, plugins and skills you don't use.`);
  }
  if (s.replies >= 40 || s.peakContext >= 120_000) {
    out.push(`Long conversation: ${s.replies} replies, up to ${shortTokens(s.peakContext)} each. Start a new chat for each new task.`);
  }
  if (s.bigOutputs >= 3) {
    out.push(`${s.bigOutputs} very large tool results. Ask for filtered or last-lines output; Token saver caps it.`);
  }
  if (/opus|fable|astra|-sol\b/i.test(s.model)) {
    out.push(`Ran on ${s.model}. Use a smaller model for routine work.`);
  }
  if (/^(high|xhigh|max|ultra)$/.test(s.effort)) {
    out.push(`Reasoning effort was ${s.effort}. Medium or low is enough for most edits.`);
  }
  return out;
}
