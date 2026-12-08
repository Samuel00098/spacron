import { rollupChanges, runSentence } from '$lib/services/terminal-chat-rich';
import { describe, expect, it } from 'vitest';
import { chatItemForClaude } from './claude-session';
import { chatItemForAcpUpdate, modelsFrom } from './acp-session';
import { chatItemForPi } from './pi-session';

describe('structured driver event mappings', () => {
  it('summarizes an ACP file read even when the tool title includes the filename', () => {
    const item = chatItemForAcpUpdate('acp:kilo', { params: { update: {
      sessionUpdate: 'tool_call', toolCallId: 'read-1', kind: 'read',
      title: 'Read .spacron/project-brief/SKILL.md', status: 'completed',
    } } });
    expect(item).not.toBeNull();
    expect(runSentence([item!], false)).toBe('Read 1 file');
  });

  it("reads Grok's reasoning levels from the model's _meta", () => {
    const [model] = modelsFrom({ models: { availableModels: [{ modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { reasoningEfforts: [{ id: 'high', default: true }, { id: 'low', default: false }] } }] } });
    expect(model).toMatchObject({ efforts: ['high', 'low'], defaultEffort: 'high' });
  });

  it('maps Claude assistant stream-json', () => {
    expect(chatItemForClaude({ type: 'assistant', uuid: 'claude-1', message: { content: [{ type: 'text', text: 'pong' }] } })).toEqual({ id: 'claude-1', kind: 'assistant', text: 'pong' });
  });

  for (const agent of ['opencode', 'grok', 'antigravity', 'cursor', 'copilot', 'kimi', 'hermes', 'omp']) {
    it(`maps ${agent} ACP agent message chunks`, () => {
      expect(chatItemForAcpUpdate(agent, { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pong' }, id: `${agent}-1` } } })).toEqual({ id: `${agent}-1`, kind: 'assistant', text: 'pong' });
    });
  }

  it('maps Pi RPC assistant messages', () => {
    expect(chatItemForPi({ type: 'message', id: 'pi-1', text: 'pong' })).toEqual({ id: 'pi-1', kind: 'assistant', text: 'pong' });
  });

  it('reads the ACP v2 model config option returned for the connected account', () => {
    expect(modelsFrom({
      configOptions: [{
        configId: 'model',
        type: 'select',
        currentValue: 'account-model',
        options: [
          { value: 'account-model', name: 'Account model' },
          { value: 'fallback-model', name: 'Fallback model' },
        ],
      }],
    })).toEqual([
      { id: 'account-model', label: 'Account model', description: null, efforts: [], defaultEffort: null, isDefault: true },
      { id: 'fallback-model', label: 'Fallback model', description: null, efforts: [], defaultEffort: null, isDefault: false },
    ]);
  });

  it('keeps ACP chunks and tool updates on the same rich item', () => {
    expect(chatItemForAcpUpdate('opencode', { params: { update: { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'hel' }] } } }, 'assistant-1')).toEqual({ id: 'assistant-1', kind: 'assistant', text: 'hel' });
    expect(chatItemForAcpUpdate('opencode', { params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed', content: [{ type: 'text', text: 'done' }] } } })).toMatchObject({ id: 'tool-1', kind: 'tool', toolOutput: 'done', toolStatus: 'done' });
  });

  it.each(['gemini', 'opencode', 'grok', 'antigravity', 'cursor', 'copilot', 'kimi', 'hermes', 'omp'])('maps %s edit locations and diffs into the turn file summary', (agent) => {
    const diff = chatItemForAcpUpdate(agent, {
      sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed',
      content: [{ type: 'diff', path: 'src/edit.ts', oldText: 'before', newText: 'after' }],
    });
    const deletion = chatItemForAcpUpdate(agent, {
      sessionUpdate: 'tool_call', toolCallId: 'delete', status: 'completed',
      kind: 'delete', locations: [{ path: 'src/remove.ts' }],
    });
    expect(rollupChanges([diff!, deletion!])).toEqual([
      { path: 'src/edit.ts', added: 1, removed: 1, created: false, deleted: false },
      { path: 'src/remove.ts', added: 0, removed: 0, created: false, deleted: true },
    ]);
  });

  it('reads Antigravity v2 model + thought_level configOptions without duplicating legacy effort variants', () => {
    const models = modelsFrom({
      models: {
        availableModels: [
          { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
          { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
          { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
          { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
          { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
          { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
          { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
          { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          { modelId: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
        ],
        currentModelId: 'gemini-4-neon-high',
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
            { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
            { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'xhigh', name: 'Extra' },
          ],
        },
      ],
    });
    expect(models).toEqual([
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', isDefault: true },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', description: null, efforts: ['low', 'medium', 'high'], defaultEffort: null, isDefault: false },
      { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', description: null, efforts: [], defaultEffort: null, isDefault: false },
      { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', description: null, efforts: [], defaultEffort: null, isDefault: false },
    ]);
  });

  it('accepts Pi stream deltas with an explicit shared fallback id', () => {
    expect(chatItemForPi({ type: 'message_update', delta: 'hel' }, 'pi-assistant-1')).toEqual({ id: 'pi-assistant-1', kind: 'assistant', text: 'hel' });
  });

  it('maps Pi 1.8 RPC events cleanly without echoing user prompts or doubling streamed text', () => {
    expect(chatItemForPi({ type: 'message_start', message: { role: 'user', content: 'hi' } })).toBeNull();
    expect(chatItemForPi({ type: 'message_end', message: { role: 'user', content: 'hi' } })).toBeNull();
    expect(chatItemForPi({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello' },
    }, 'pi-a1')).toEqual({ id: 'pi-a1', kind: 'assistant', text: 'Hello' });
    expect(chatItemForPi({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Plan...' },
    }, 'pi-r1')).toEqual({ id: 'pi-r1', kind: 'reasoning', text: 'Plan...' });
    expect(chatItemForPi({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: 'Hello world' },
    }, 'pi-a1')).toBeNull();
    expect(chatItemForPi({
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '{"command":"ls"}' },
    }, 'pi-a1')).toBeNull();
    expect(chatItemForPi({
      type: 'tool_execution_start',
      toolCallId: 'call_1',
      toolName: 'bash',
      args: { command: 'ls' },
    })).toEqual({
      id: 'call_1',
      kind: 'tool',
      text: '',
      toolName: 'bash',
      toolInput: '{"command":"ls"}',
      toolStatus: 'running',
    });
    expect(chatItemForPi({
      type: 'tool_execution_end',
      toolCallId: 'call_1',
      toolName: 'bash',
      result: { content: [{ type: 'text', text: 'README.md' }] },
      isError: false,
    })).toEqual({
      id: 'call_1',
      kind: 'tool',
      text: '',
      toolName: 'bash',
      toolOutput: 'README.md',
      toolStatus: 'done',
    });
  });
});
