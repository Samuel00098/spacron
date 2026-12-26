import { describe, expect, it } from 'vitest';
import { latestTodos } from './terminal-chat-rich';
import { todoToolArgs, todoToolEnv, todoToolFlags } from './agent-todo-tools';

describe('to-do tools', () => {
  it('are asked for only from the agents that hide them', () => {
    expect(todoToolEnv('claude --continue')).toEqual({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' });
    expect(todoToolArgs('codex')).toEqual(['-c', 'tools.update_plan.enabled=true']);
    expect(todoToolFlags('codex')).toBe(' -c tools.update_plan.enabled=true');
    expect(todoToolEnv('codex')).toEqual({});
    expect(todoToolFlags('claude')).toBe('');
    expect(todoToolFlags('agy')).toBe('');
    expect(todoToolArgs(null)).toEqual([]);
  });

  it("shows Claude's tasks as it reports them (Claude Code 2.1.358)", () => {
    const tool = (id: string, toolName: string, toolData: object, toolOutput: string) =>
      ({ id, kind: 'tool' as const, text: '', toolName, toolData, toolOutput, toolStatus: 'done' as const });
    expect(latestTodos([
      tool('1', 'TaskCreate', { subject: 'Read', description: 'Step 1' }, 'Task #1 created successfully: Read'),
      tool('2', 'TaskCreate', { subject: 'Write', description: 'Step 2' }, 'Task #2 created successfully: Write'),
      tool('3', 'TaskUpdate', { taskId: '1', status: 'completed' }, 'Updated task #1 status'),
    ])).toEqual([{ text: 'Read', status: 'completed' }, { text: 'Write', status: 'pending' }]);
  });
});
