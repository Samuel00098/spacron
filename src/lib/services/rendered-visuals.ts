/**
 * Visuals an agent showed with `html_render`. As in T3 Code, they appear from
 * the tool call itself, above that turn's final reply, whether or not the agent
 * writes anything about them.
 */
import { parseVisualDirective, type VisualDirective } from '$lib/components/terminal/ChatVisual';

interface Item {
  id: string;
  kind: string;
  text: string;
  toolName?: string | null;
  toolOutput?: string | null;
  toolStatus?: string | null;
}

export type VisualBlock =
  | { type: 'activity'; id: string; items: Item[] }
  | { type: string; item: Item };

const keyOf = (block: VisualBlock): string => ('items' in block ? block.id : block.item.id);

/** The pages a successful `html_render` call saved. */
export function visualsFromTool(item: Item): VisualDirective[] {
  if (item.kind !== 'tool' || item.toolStatus === 'error' || !/html_render/i.test(item.toolName ?? '')) return [];
  // Some agents hand back the result as JSON, with its newlines escaped.
  return (item.toolOutput ?? '').split(/\r?\n|\\n/).flatMap((line) => {
    // Only the directive itself: a JSON wrapper may follow it on the line.
    const written = /::spacron-visual\{[^}]*\}/.exec(line.replace(/\\"/g, '"'))?.[0];
    const found = written ? parseVisualDirective(written) : null;
    return found ? [found] : [];
  });
}

/**
 * Which block shows which rendered visuals: the turn's last reply, or its last
 * activity while there is no reply yet. One the reply already places with its
 * own `::spacron-visual` line is left where the agent put it.
 */
export function renderedVisuals(blocks: VisualBlock[]): Map<string, VisualDirective[]> {
  const out = new Map<string, VisualDirective[]>();
  let turn: VisualBlock[] = [];
  const close = () => {
    const replies = turn.filter((block) => block.type === 'assistant');
    const written = replies.map((block) => ('item' in block ? block.item.text : '')).join('\n');
    const found = new Map<string, VisualDirective>();
    for (const block of turn) {
      if (!('items' in block)) continue;
      for (const visual of block.items.flatMap(visualsFromTool)) {
        if (!written.includes(`file="${visual.file}"`)) found.set(visual.file, visual);
      }
    }
    const anchor = replies[replies.length - 1] ?? [...turn].reverse().find((block) => block.type === 'activity');
    if (found.size && anchor) out.set(keyOf(anchor), [...found.values()]);
    turn = [];
  };
  for (const block of blocks) {
    if (block.type === 'user') close();
    else turn.push(block);
  }
  close();
  return out;
}
