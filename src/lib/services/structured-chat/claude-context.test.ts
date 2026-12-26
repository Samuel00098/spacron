import { describe, expect, it } from 'vitest';
import { backgroundTasksFrom, contextUsageFrom, endedBackgroundTask, extractClaudeBackgroundTaskMeta, promptTokensFrom } from './claude-session';

// Trimmed from a live `get_context_usage` response (Claude CLI, 2026-11-21).
const live = {
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 3583, kind: 'used' },
    { id: 'system_tools', name: 'System tools', tokens: 17274, kind: 'used' },
    { id: 'system_tools_deferred', name: 'System tools (deferred)', tokens: 26459, kind: 'deferred' },
    { id: 'messages', name: 'Messages', tokens: 10, kind: 'used' },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
    { id: 'free_space', name: 'Free space', tokens: 934244, kind: 'free' },
  ],
  totalTokens: 32756,
  maxTokens: 1000000,
};

describe('Claude context usage', () => {
  it('keeps the window total and only the categories that occupy it', () => {
    expect(contextUsageFrom(live)).toEqual({
      contextUsed: 32756,
      contextWindow: 1000000,
      contextBreakdown: [
        { name: 'System prompt', tokens: 3583 },
        { name: 'System tools', tokens: 17274 },
        { name: 'Messages', tokens: 10 },
      ],
    });
  });

  it('ignores a response without totals', () => {
    expect(contextUsageFrom({})).toBeNull();
    expect(contextUsageFrom(null)).toBeNull();
  });

  it('sizes the conversation from one model call, not from subagents or the turn total', () => {
    const usage = { input_tokens: 4, cache_read_input_tokens: 30000, cache_creation_input_tokens: 500, output_tokens: 900 };
    expect(promptTokensFrom({ type: 'assistant', parent_tool_use_id: null, message: { usage } })).toBe(30504);
    expect(promptTokensFrom({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { usage } })).toBeNull();
    expect(promptTokensFrom({ type: 'result', usage })).toBeNull();
    expect(promptTokensFrom({ type: 'assistant', message: { usage: { input_tokens: 0 } } })).toBeNull();
  });
});

// Shape from a live run of Claude Code 2.1.332.
describe('Claude background tasks', () => {
  it('takes the whole live set and leaves out housekeeping', () => {
    expect(backgroundTasksFrom({ tasks: [
      { task_id: 'b1', task_type: 'local_bash', description: 'Run the dev server' },
      { task_id: 'm1', task_type: 'monitor', description: 'Housekeeping', ambient: true },
    ] })).toEqual([{ id: 'b1', description: 'Run the dev server' }]);
    expect(backgroundTasksFrom({ tasks: [] })).toEqual([]);
  });

  it('captures output_file and command when present on background_tasks_changed', () => {
    expect(backgroundTasksFrom({
      tasks: [{
        task_id: 'b2',
        task_type: 'local_bash',
        description: 'Build app',
        output_file: 'C:\\Temp\\claude\\tasks\\b2.output',
        command: 'npm run build',
      }],
    })).toEqual([{
      id: 'b2',
      description: 'Build app',
      outputFile: 'C:\\Temp\\claude\\tasks\\b2.output',
      command: 'npm run build',
    }]);
  });

  it('extracts background task output paths from task_started and tool_result frames', () => {
    expect(extractClaudeBackgroundTaskMeta({
      type: 'system',
      subtype: 'task_started',
      task_id: 'b9',
      output_file: '/tmp/claude/sess/tasks/b9.output',
      tool_use_id: 'toolu_1',
    })).toEqual([{
      id: 'b9',
      outputFile: '/tmp/claude/sess/tasks/b9.output',
      command: undefined,
      toolUseId: 'toolu_1',
    }]);

    expect(extractClaudeBackgroundTaskMeta({
      type: 'user',
      message: {
        content: [{
          type: 'tool_result',
          tool_use_id: 'toolu_2',
          content: 'Command running in background with ID: b64t2jxcl. Output is being written to: C:\\Users\\me\\AppData\\Local\\Temp\\claude\\tasks\\b64t2jxcl.output',
        }],
      },
    })).toEqual([{
      id: 'b64t2jxcl',
      outputFile: 'C:\\Users\\me\\AppData\\Local\\Temp\\claude\\tasks\\b64t2jxcl.output',
      toolUseId: 'toolu_2',
    }]);
  });

  it('knows when a background task is over', () => {
    const frame = { type: 'system', subtype: 'task_notification', task_id: 'b5k', status: 'completed' };
    expect(endedBackgroundTask(frame)).toBe('b5k');
    expect(endedBackgroundTask({ ...frame, status: 'running' })).toBeNull();
    expect(endedBackgroundTask({ ...frame, subtype: 'task_progress' })).toBeNull();
  });

  it('stops the output path before the sentence the CLI writes after it', () => {
    const path = 'C:\\Users\\JO DOE\\AppData\\Local\\Temp\\claude\\s.1\\tasks\\b5k.output';
    expect(extractClaudeBackgroundTaskMeta({
      type: 'user',
      message: {
        content: [{
          type: 'tool_result',
          tool_use_id: 'toolu_3',
          content: `Command running in background with ID: b5k. Output is being written to: ${path}. You will be notified when it completes. To check interim output, use Read on that file path.\nSession cwd remains C:\\x`,
        }],
      },
    })).toEqual([{ id: 'b5k', outputFile: path, toolUseId: 'toolu_3' }]);
  });
});
