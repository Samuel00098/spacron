/**
 * Prose-only spoken edits: self-correction ("backtrack") and spoken lists.
 *
 * Both are deliberately conservative, in the same spirit as
 * technical-transcript.ts: a rule fires only on a form that is not ordinary
 * English, and anything ambiguous is left for the LLM rewrite. Callers must run
 * these on prose only (never a terminal payload) and BEFORE the spoken
 * punctuation table, while "comma" has already been heard as a comma only if
 * the engine wrote one.
 */

const WORD = String.raw`[\p{L}\p{N}][\p{L}\p{N}'’.\-]*`;

/** "scratch that" / "delete that": drop the clause spoken just before it. */
const SCRATCH_RE = /[,;]?\s*\b(?:scratch that|strike that|delete that|ignore that)\b[\s,.]*/giu;

/**
 * "<prev words>, actually <1-3 words>" and the "no wait" / "I mean" family.
 * The correction replaces the same number of words directly before the cue,
 * which is what "coffee at 2, actually 3" and "send it to John, I mean Mary"
 * mean. "Actually" and "I mean" need a comma or full stop before them and a
 * correction that ends the clause, so "that is actually fine" and "I mean it"
 * are untouched.
 */
const CORRECTION_RE = new RegExp(
  String.raw`(?<before>(?:${WORD}\s+)*?${WORD})` +
    String.raw`(?<sep>\s*[,.;]\s*|\s+)` +
    String.raw`(?:(?<hard>no,? wait|wait,? no|sorry,? no|no sorry)|(?<soft>actually|i mean|or rather|rather))` +
    String.raw`[\s,]+(?<fix>${WORD}(?:\s+${WORD}){0,2})(?=\s*(?:[,.;!?]|$))`,
  'giu',
);

function words(s: string) {
  return s.trim().split(/\s+/).filter(Boolean);
}

function backtrackScratch(text: string) {
  let out = text;
  // Re-run until stable: each pass resolves one cue from the left.
  for (let i = 0; i < 8; i += 1) {
    const m = new RegExp(SCRATCH_RE.source, 'iu').exec(out);
    if (!m) break;
    const head = out.slice(0, m.index);
    const cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '), head.lastIndexOf('\n'));
    const keep = cut < 0 ? '' : head.slice(0, cut + 1);
    out = `${keep}${keep ? ' ' : ''}${out.slice(m.index + m[0].length)}`.trim();
  }
  return out;
}

function backtrackCorrection(text: string) {
  return text.replace(CORRECTION_RE, (...args) => {
    const g = args[args.length - 1] as { before: string; sep: string; hard?: string; soft?: string; fix: string };
    const hard = Boolean(g.hard);
    // Soft cues must follow a comma, semicolon or full stop.
    if (!hard && !/[,.;]/.test(g.sep)) return args[0] as string;
    const fix = words(g.fix);
    const before = words(g.before);
    const n = Math.min(fix.length, before.length);
    if (n === 0) return args[0] as string;
    // A bare number can only correct a number or a short word, never a clause.
    return [...before.slice(0, before.length - n), ...fix].join(' ');
  });
}

/** Apply self-corrections. Safe to call on any prose; no-op without a cue. */
export function applyBacktrack(input: string): string {
  if (!input) return input;
  return backtrackCorrection(backtrackScratch(input));
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];

/**
 * Turn a spoken sequence into a numbered list, one item per line. Only fires
 * on an unbroken run starting at the beginning: "first ... second ..." or
 * "number one ... number two ...", at least two items. A lone "first" or a
 * run that skips a number is left as prose.
 */
export function applySpokenList(input: string): string {
  if (!input) return input;
  const styles: Array<(i: number) => string> = [
    (i) => ORDINALS[i],
    (i) => `number ${NUMBER_WORDS[i]}`,
  ];
  for (const marker of styles) {
    const first = new RegExp(String.raw`(^|[.!?]\s+)${marker(0)}\b[,:]?\s+`, 'iu').exec(input);
    if (!first) continue;
    const lead = input.slice(0, first.index + first[1].length);
    let rest = input.slice(first.index + first[0].length);
    const items: string[] = [];
    let i = 0;
    for (;;) {
      if (i + 1 >= ORDINALS.length) break;
      const next = new RegExp(String.raw`[,.;]?\s+(?:and\s+)?${marker(i + 1)}\b[,:]?\s+`, 'iu').exec(rest);
      if (!next) break;
      items.push(rest.slice(0, next.index));
      rest = rest.slice(next.index + next[0].length);
      i += 1;
    }
    if (i < 1) continue;
    items.push(rest);
    const clean = items.map((s) => s.trim().replace(/[,.;]+$/, '').trim()).filter(Boolean);
    if (clean.length < 2) continue;
    const list = clean.map((s, n) => `${n + 1}. ${s.charAt(0).toUpperCase()}${s.slice(1)}`).join('\n');
    return `${lead.trimEnd()}${lead.trim() ? "\n" : ""}${list}`;
  }
  return input;
}
