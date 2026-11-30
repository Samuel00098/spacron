import { describe, expect, it } from 'vitest';
import { renderedVisuals, visualsFromTool, type VisualBlock } from './rendered-visuals';

const line = '::spacron-visual{file="v-budget-1a2b3c.html" title="Budget"}';
const tool = (output: string, patch: Record<string, string> = {}) => ({
  id: 't1', kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__html_render', toolOutput: output, toolStatus: 'done', ...patch,
});
const user = (id: string): VisualBlock => ({ type: 'user', item: { id, kind: 'user', text: 'q' } });
const reply = (id: string, text = 'Done.'): VisualBlock => ({ type: 'assistant', item: { id, kind: 'assistant', text } });
const activity = (output: string): VisualBlock => ({ type: 'activity', id: 'act', items: [tool(output)] });

describe('visuals shown by html_render', () => {
  it('reads the page from the tool result, plain or JSON-escaped, and only from a success', () => {
    expect(visualsFromTool(tool(`Shown.\n${line}`))[0]).toEqual({ file: 'v-budget-1a2b3c.html', title: 'Budget' });
    expect(visualsFromTool(tool(`[{"type":"text","text":"Shown.\\n${line.replace(/"/g, '\\"')}"}]`))).toHaveLength(1);
    expect(visualsFromTool(tool(line, { toolStatus: 'error' }))).toEqual([]);
    expect(visualsFromTool(tool(line, { toolName: 'read_file' }))).toEqual([]);
  });

  it('puts it on the final reply of its own turn', () => {
    const shown = renderedVisuals([user('u1'), activity(line), reply('a1'), reply('a2'), user('u2'), reply('a3')]);
    expect([...shown.keys()]).toEqual(['a2']);
  });

  it('shows it on the activity until a reply arrives', () => {
    expect([...renderedVisuals([user('u1'), activity(line)]).keys()]).toEqual(['act']);
  });

  it('does not show it twice when the reply already has the line', () => {
    expect(renderedVisuals([user('u1'), activity(line), reply('a1', `Here:\n${line}`)]).size).toBe(0);
  });
});
