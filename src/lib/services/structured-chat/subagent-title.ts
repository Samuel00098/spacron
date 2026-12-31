/**
 * Pure, dependency-free helper for turning a raw delegated subagent prompt
 * into a concise thread title before the async AI/agent title upgrade returns.
 */
export function stripSubagentReportBoilerplate(text: string): string {
  const cleaned = text.trim();
  if (!cleaned) return '';
  const idx = cleaned.search(
    /\n\n(?:You are working in the project's main checkout|Commit your work on your branch|When you are FINISHED, write your summary to)/,
  );
  return (idx >= 0 ? cleaned.slice(0, idx) : cleaned).trim();
}

export function deriveSubagentTitle(assignment: string, fallback = ''): string {
  const cleaned = stripSubagentReportBoilerplate(assignment || '');
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+>#]+\s*|\d+\.\s+)/, '').trim())
    .find((line) => line.length > 0) ?? '';
  if (!firstLine) return fallback.trim();

  let title = firstLine
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\([^)]{10,}\)/g, ' ')
    .replace(/^(?:please|can you|could you|help me|i want you to|i need you to)\s+/i, '')
    .replace(/^(?:do|perform|run|conduct|execute|carry out)\s+(?:a|an|the)?\s*/i, '')
    .replace(/^(?:concise|brief|quick|short|thorough|detailed|read-only|readonly)[,\s]+/i, '')
    .replace(/^(?:concise|brief|quick|short|thorough|detailed|read-only|readonly)[,\s]+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const clauseEnd = title.search(/[.!?](?:\s|$)|:\s|;\s/);
  if (clauseEnd >= 10) {
    title = title.slice(0, clauseEnd).trim();
  }
  title = title.replace(/[,:;\-–—]+$/, '').trim();
  if (!title) return fallback.trim();

  const maxLen = 46;
  if (title.length > maxLen) {
    const cut = title.slice(0, maxLen - 1);
    const space = cut.lastIndexOf(' ');
    title = `${(space >= 18 ? cut.slice(0, space) : cut).trimEnd()}…`;
  }
  return title.charAt(0).toUpperCase() + title.slice(1);
}
