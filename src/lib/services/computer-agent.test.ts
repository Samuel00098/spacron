import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startChat: vi.fn(() => 'record-1'), send: vi.fn(async (..._args: unknown[]) => {}),
  ready: vi.fn((): string | null => null), offered: vi.fn(() => true), keyExists: vi.fn(async (_provider?: string) => true), models: vi.fn(),
  caps: new Map<string, { vision: boolean; reasoning: boolean | null; reasoningEffort: boolean | null; tools: boolean | null }>(),
}));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({ pickDefaultStructuredAgent: () => 'claude' }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  sendStandaloneStructuredMessage: mocks.send,
}));
vi.mock('./computer-agent-ready', () => ({ takeReadyChat: mocks.ready, createComputerAgentChat: mocks.startChat }));
vi.mock('$lib/services/orchestrator/brain-tools', () => ({ desktopToolsOffered: mocks.offered }));
vi.mock('$lib/services/ai-keychain', () => ({ providerApiKeyExists: mocks.keyExists, listProviderModels: mocks.models }));
vi.mock('$lib/services/model-capabilities', () => ({
  loadModelCaps: async () => {},
  capsFor: (provider: string, model: string) => mocks.caps.get(`${provider}:${model}`) ?? null,
}));

import { startComputerTask } from './computer-agent';
import { getComputerAgentName, saveComputerAgentName } from './computer-agent-name';
import { forgetScreenVoiceModels, resolveScreenVoiceSettings } from './live-voice-settings';

const only = (provider: string) => ({ provider: provider as never, model: '', voice: '' });

beforeEach(() => { vi.clearAllMocks(); mocks.caps.clear(); });

it('starts the chosen agent with the task first, so the task names the chat', async () => {
  await startComputerTask('  Open my Downloads folder ', { provider: 'codex', model: 'm1', access: 'ask' });
  expect(mocks.startChat).toHaveBeenCalledWith({ provider: 'codex', model: 'm1', access: 'ask' });
  const [id, text] = mocks.send.mock.calls[0] as unknown as [string, string];
  expect(id).toBe('record-1');
  expect(text.split('\n')[0]).toBe('Open my Downloads folder');
  expect(text).toContain('desktop_list_windows');
});

it('tells Antigravity how to call the tools without looking them up, and only Antigravity', async () => {
  await startComputerTask('Open Notepad', { provider: 'antigravity', model: null, access: 'ask' });
  expect(mocks.send.mock.calls[0][1]).toContain('"ToolName":"desktop_actions"');
  await startComputerTask('Open Notepad', { provider: 'claude', model: null, access: 'ask' });
  expect(mocks.send.mock.calls[1][1]).not.toContain('call_mcp_tool');
});

it('gives the first task to the agent that is already started', async () => {
  mocks.ready.mockReturnValueOnce('record-7');
  const onChat = vi.fn();
  await startComputerTask('Open Notepad', { provider: 'codex', model: null, access: 'ask' }, { onChat });
  expect(mocks.startChat).not.toHaveBeenCalled();
  expect(onChat).toHaveBeenCalledWith('record-7');
  expect(mocks.send).toHaveBeenCalledWith('record-7', expect.stringContaining('desktop_list_windows'));
});

it('sends a follow-up to the same chat as it was said', async () => {
  await startComputerTask('now close it', { provider: 'codex', model: null, access: 'ask' }, { recordId: 'record-9' });
  expect(mocks.startChat).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledWith('record-9', 'now close it');
});

it('goes by its name and is given the open windows, on a follow-up too', async () => {
  saveComputerAgentName('  Nova\n ');
  const choice = { provider: 'codex' as const, model: null, access: 'ask' as const };
  await startComputerTask('Open Notepad', choice, { windows: '12 Chrome' });
  expect(mocks.send.mock.calls[0][1]).toMatch(/You are Nova,[\s\S]*12 Chrome$/);
  await startComputerTask('close it', choice, { recordId: 'r', windows: '12 Chrome', front: { window: '12', controls: 'UI tree of window 12:\n[e1] Window "X"\n  [e2] Edit "Search" @0.5,0.1' } });
  expect(mocks.send.mock.calls[1][1]).toMatch(/^close it\n[\s\S]*12 Chrome\n[\s\S]*:\nWindow "X"\n  Edit "Search"$/);
  saveComputerAgentName('');
  expect(getComputerAgentName()).toBe('Dash');
});

it('starts nothing while computer use is off', async () => {
  mocks.offered.mockReturnValueOnce(false);
  await expect(startComputerTask('Open Notepad', { provider: 'codex', model: null, access: 'ask' })).rejects.toThrow('Allow computer use');
  expect(mocks.startChat).not.toHaveBeenCalled();
});

it('never picks a Gemini Live model that cannot use tools', async () => {
  mocks.models.mockResolvedValue(['gemini-live-duplex-1', 'gemini-4-live-translate', 'gemini-2.5-flash-native-audio', 'gemini-4-live'].map((id) => ({ id })));
  const base = { voice: '', model: '' };
  expect((await resolveScreenVoiceSettings({ ...base, provider: 'openai' })).model).toBe('gemini-4-live');
  expect((await resolveScreenVoiceSettings({ ...base, provider: 'google', model: 'gemini-live-duplex-1' })).model).toBe('gemini-4-live');
  forgetScreenVoiceModels();
  mocks.models.mockResolvedValue([{ id: 'gemini-live-duplex-1' }]);
  await expect(resolveScreenVoiceSettings({ ...base, provider: 'openai' }, only('google'))).rejects.toThrow('No Gemini Live');
});

it('talks through any provider with a key, or the one that was picked', async () => {
  const empty = { provider: 'openai' as const, model: '', voice: '' };
  mocks.models.mockImplementation(async (provider: string) => [{ id: provider === 'openai' ? 'gpt-realtime' : `${provider}-live` }]);
  mocks.keyExists.mockImplementation(async (provider?: string) => provider !== 'google');
  expect(await resolveScreenVoiceSettings(empty)).toMatchObject({ provider: 'openai', model: 'gpt-realtime', voice: 'alloy', desktopControl: true, voiceVision: true });
  expect(await resolveScreenVoiceSettings(empty, only('xai'))).toMatchObject({ provider: 'xai', model: 'xai-live', voice: 'ara', desktopControl: true, voiceVision: false });
  // When a live model catalogue reports vision for xAI (or any future provider), voiceVision turns on automatically.
  mocks.caps.set('xai:xai-live', { vision: true, reasoning: null, reasoningEffort: null, tools: true });
  expect(await resolveScreenVoiceSettings(empty, only('xai'))).toMatchObject({ provider: 'xai', model: 'xai-live', desktopControl: true, voiceVision: true });
  await expect(resolveScreenVoiceSettings(empty, only('google'))).rejects.toThrow('Save a Gemini Live key');
  // The user's own model and voice for that provider win.
  const saved = { provider: 'openai' as const, model: 'gpt-realtime-mini', voice: 'cedar', pushToTalk: true };
  expect(await resolveScreenVoiceSettings(saved)).toMatchObject({ model: 'gpt-realtime-mini', voice: 'cedar', pushToTalk: false });
  await expect(resolveScreenVoiceSettings(empty, only('custom-1'))).rejects.toThrow('Choose a model and a voice');
  // What was picked for the pill wins over Live Voice.
  expect(await resolveScreenVoiceSettings(saved, { provider: 'openai', model: 'gpt-realtime-2', voice: 'marin' })).toMatchObject({ model: 'gpt-realtime-2', voice: 'marin' });
  expect(await resolveScreenVoiceSettings(empty, { provider: 'xai', model: '', voice: 'rex' })).toMatchObject({ model: 'xai-live', voice: 'rex' });
  expect(await resolveScreenVoiceSettings(empty, { provider: 'custom-1' as never, model: 'm', voice: 'v' })).toMatchObject({ provider: 'custom-1', model: 'm', voice: 'v' });
  mocks.keyExists.mockImplementation(async () => true);
});
