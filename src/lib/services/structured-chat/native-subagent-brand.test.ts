import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentBrandKey } from '$lib/components/shared/agentBrands';
import { chatItemsForClaude, claudeSubagentFrom } from './claude-session';
import { getStructuredSubagents, structuredChatProvider } from './registry';

describe('native subagent identity', () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads Claude's `Agent` tool as a Claude child and keeps its task when the result lands", () => {
    const [call] = chatItemsForClaude({ type: 'assistant', uuid: 'u1', message: { content: [
      { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: { description: 'Check quotas', prompt: 'Long prompt', subagent_type: 'Explore' } },
    ] } });
    const running = claudeSubagentFrom(1, call.subagentId!, call);
    expect(running).toMatchObject({ agent: 'claude', name: 'Explore', assignment: 'Check quotas', status: 'running' });

    const [result] = chatItemsForClaude({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'All good' },
    ] } });
    expect(claudeSubagentFrom(1, 'toolu_1', result, running)).toMatchObject({
      agent: 'claude', name: 'Explore', assignment: 'Check quotas', status: 'completed', output: 'All good', startedAt: running.startedAt,
    });
  });

  it.each([
    ['claude', 'claude'], ['codex', 'codex'], ['pi', 'pi'], ['opencode', 'opencode'], ['grok', 'grok'], ['cursor', 'agent'], ['copilot', 'copilot'],
  ])("gives %s's native children its own brand", (agent, brand) => {
    const provider = structuredChatProvider(agent);
    expect(provider).not.toBeNull();
    vi.spyOn(provider!, 'subagents').mockReturnValue([
      { id: 'n1', parentSessionId: 9001, agent: 'Agent', assignment: 'x', status: 'running', startedAt: 1 },
    ]);
    const [child] = getStructuredSubagents(agent, 9001);
    expect(child.origin).toBe('native');
    expect(agentBrandKey(child.agent, child.agent)).toBe(brand);
  });
});
