import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { desktopGrantQueue } from '$lib/stores/computerUse';
import { createVoiceDesktop, pickActiveWindowId, screenVoiceInstructions, voiceDesktopToolsFor } from './live-voice-desktop';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

let picture = 'a';
let frameError = '';
beforeEach(() => {
  vi.useFakeTimers();
  picture = 'a';
  frameError = '';
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    if (command === 'mcp_desktop_live_frame') {
      if (frameError) throw frameError;
      return { data: picture, title: 'Notes' };
    }
    if (command === 'mcp_call_desktop_tool') return { text: 'Clicked.', images: [] };
    return undefined;
  });
});
afterEach(() => { vi.useRealTimers(); desktopGrantQueue.set([]); });

const commands = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);

it('sends a picture on request, then only when the window changes, and stops at the end of the call', async () => {
  const sendImage = vi.fn((_data: string) => true);
  const onWatch = vi.fn();
  const desktop = createVoiceDesktop({ sendImage, onWatch });
  expect(desktop.tainted()).toBe(false);
  await desktop.call('1', 'desktop_screenshot', { window: '7', reason: 'Look at your notes' });
  expect(commands('mcp_desktop_live_frame')[0][1]).toMatchObject({ window: '7', reason: 'Look at your notes' });
  expect(desktop.tainted()).toBe(true);
  expect(onWatch).toHaveBeenLastCalledWith('Notes');
  await vi.advanceTimersByTimeAsync(3000);
  expect(sendImage).toHaveBeenCalledTimes(1);
  expect(commands('mcp_desktop_live_frame').at(-1)![1]).toMatchObject({ reason: null });
  picture = 'b';
  await vi.advanceTimersByTimeAsync(1000);
  expect(sendImage).toHaveBeenLastCalledWith('b');
  desktop.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(onWatch).toHaveBeenLastCalledWith('');
  expect(commands('mcp_desktop_end_chat_turn')).toHaveLength(2);
  const before = vi.mocked(invoke).mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(vi.mocked(invoke).mock.calls.length).toBe(before);
});

it('shows the result of an action before reporting it, never faster than one picture a second', async () => {
  const sent: number[] = [];
  const desktop = createVoiceDesktop({ sendImage: () => { sent.push(Date.now()); return true; }, onWatch: () => {} });
  const done = Promise.all(['1', '2', '3'].map((id, i) => desktop.call(id, 'desktop_click', { window: '7', x: 0.5, y: 0.5, reason: String(i) })
    .then((result) => { expect(sent.length).toBeGreaterThan(i); return result; })));
  for (let i = 0; i < 40; i += 1) { picture = String(i); await vi.advanceTimersByTimeAsync(250); }
  expect((await done)[0]).toContain('A new picture');
  expect(sent.length).toBeGreaterThan(3);
  for (let i = 1; i < sent.length; i += 1) expect(sent[i] - sent[i - 1]).toBeGreaterThanOrEqual(1000);
  desktop.close();
});

it('skips cancelled actions and ends the view when the window goes away', async () => {
  const onWatch = vi.fn();
  const desktop = createVoiceDesktop({ sendImage: () => true, onWatch });
  desktop.cancel(['1']);
  await expect(desktop.call('1', 'desktop_click', { window: '7' })).rejects.toThrow('Cancelled');
  expect(commands('mcp_call_desktop_tool')).toHaveLength(0);
  await desktop.call('2', 'desktop_screenshot', { window: '7' });
  frameError = 'closed';
  await vi.advanceTimersByTimeAsync(1000);
  expect(onWatch).toHaveBeenLastCalledWith('');
  desktop.close();
});

it('declines its own open permission dialog when the call ends, and starts nothing queued behind it', async () => {
  let answer = (_: unknown) => {};
  vi.mocked(invoke).mockImplementation(async (command) => command === 'mcp_call_desktop_tool'
    ? new Promise((_resolve, reject) => { answer = reject; }) : undefined);
  const desktop = createVoiceDesktop({ sendImage: () => true, onWatch: () => {} });
  const first = desktop.call('1', 'desktop_list_windows', {}).catch(String);
  const second = desktop.call('2', 'desktop_click', { window: '7' }).catch(String);
  await vi.advanceTimersByTimeAsync(0);
  const { chatId, args } = commands('mcp_call_desktop_tool')[0][1] as { chatId: string; args: object };
  expect(args).toEqual({ desktop: true });
  const ask = { sessionId: null, agentName: null, kind: 'window_list' as const, windowTitle: null, process: null, reason: '' };
  desktopGrantQueue.set([{ ...ask, requestId: 'mine', chatId }, { ...ask, requestId: 'other', chatId: 'thread:1' }]);
  desktop.close();
  expect(commands('mcp_desktop_grant_respond')).toEqual([['mcp_desktop_grant_respond', { requestId: 'mine', allow: false }]]);
  answer('declined');
  expect(await first).toContain('declined');
  expect(await second).toContain('Cancelled');
  expect(commands('mcp_call_desktop_tool')).toHaveLength(1);
});

it('picks the focused non-minimised window and lets actions/annotations default to the watched window', async () => {
  expect(pickActiveWindowId([
    '3 windows:',
    '- id 10 · "Bg" · app.exe · 800x600 at 0,0 · minimised',
    '- id 20 · "Docs" · chrome.exe · 1200x800 at 0,0',
    '- id 30 · "Notes" · notepad.exe · 900x700 at 10,10 · focused',
  ].join('\n'))).toBe('30');
  expect(pickActiveWindowId([
    '2 windows:',
    '- id 10 · "Bg" · app.exe · 800x600 at 0,0 · minimised',
    '- id 20 · "Docs" · chrome.exe · 1200x800 at 0,0',
  ].join('\n'))).toBe('20');

  vi.mocked(invoke).mockReset().mockImplementation(async (command, payload: any) => {
    if (command === 'mcp_call_desktop_tool' && payload?.name === 'desktop_list_windows') {
      return { text: '1 windows:\n- id 30 · "Notes" · notepad.exe · 900x700 at 0,0 · focused\n', images: [] };
    }
    if (command === 'mcp_call_desktop_tool') return { text: 'Done.', images: [] };
    if (command === 'mcp_desktop_live_frame') return { data: picture, title: 'Notes' };
    return undefined;
  });

  const sendImage = vi.fn(() => true);
  const onWatch = vi.fn();
  const desktop = createVoiceDesktop({ sendImage, onWatch });
  await desktop.startWatchingActive();
  expect(onWatch).toHaveBeenLastCalledWith('Notes');
  expect(sendImage).toHaveBeenCalledTimes(1);

  // desktop_annotate omits window, uses watched window, and does not capture an extra frame.
  const annResult = await desktop.call('a1', 'desktop_annotate', {
    annotations: [{ kind: 'circle', x: 0.5, y: 0.5, label: 'Here' }],
    reason: 'Point it out',
  });
  expect(annResult).toBe('Done.');
  expect(commands('mcp_call_desktop_tool').at(-1)![1]).toMatchObject({
    name: 'desktop_annotate',
    args: expect.objectContaining({ window: '30' }),
  });
  expect(sendImage).toHaveBeenCalledTimes(1);

  // desktop_actions omits window, defaults to watched window, and sends one updated frame after the batch.
  picture = 'after-batch';
  await vi.advanceTimersByTimeAsync(1000);
  const batchPromise = desktop.call('b1', 'desktop_actions', {
    actions: [{ action: 'click', x: 0.5, y: 0.5 }, { action: 'type', text: 'hi' }],
    reason: 'Fill box',
  });
  await vi.advanceTimersByTimeAsync(1200);
  expect(await batchPromise).toContain('A new picture');
  expect(commands('mcp_call_desktop_tool').at(-1)![1]).toMatchObject({
    name: 'desktop_actions',
    args: expect.objectContaining({ window: '30' }),
  });
  desktop.close();
});

it('sends screenshots on demand and after actions without idle polling when continuous is false', async () => {
  const sendImage = vi.fn((_data: string) => true);
  const onWatch = vi.fn();
  const desktop = createVoiceDesktop({ sendImage, onWatch, continuous: false });
  const shot = await desktop.call('1', 'desktop_screenshot', { window: '7', reason: 'See window' });
  expect(shot).toContain('Screenshot sent');
  expect(sendImage).toHaveBeenCalledTimes(1);
  expect(onWatch).toHaveBeenLastCalledWith('Notes');
  // No idle 1 fps polling when continuous is false.
  picture = 'changed-idle';
  await vi.advanceTimersByTimeAsync(5000);
  expect(sendImage).toHaveBeenCalledTimes(1);
  // Still sends an updated screenshot after an action.
  const actPromise = desktop.call('2', 'desktop_click', { x: 0.5, y: 0.5, reason: 'Click' });
  await vi.advanceTimersByTimeAsync(1200);
  expect(await actPromise).toContain('A new picture');
  expect(sendImage).toHaveBeenCalledTimes(2);
  expect(sendImage).toHaveBeenLastCalledWith('changed-idle');
  desktop.close();
});

it('omits screenshots and returns the updated UI tree after actions when vision is false (xAI/Grok)', async () => {
  expect(voiceDesktopToolsFor(false).some((t) => t.name === 'desktop_screenshot')).toBe(false);
  expect(voiceDesktopToolsFor(false).some((t) => t.name === 'desktop_actions')).toBe(true);
  vi.mocked(invoke).mockReset().mockImplementation(async (command, payload: any) => {
    if (command === 'mcp_call_desktop_tool' && payload?.name === 'desktop_ui_tree') {
      return { text: 'UI tree:\n[e1] Button "OK"', images: [] };
    }
    if (command === 'mcp_call_desktop_tool') return { text: 'Clicked.', images: [] };
    return undefined;
  });
  const sendImage = vi.fn(() => true);
  const desktop = createVoiceDesktop({ sendImage, onWatch: () => {}, vision: false });
  const shot = await desktop.call('1', 'desktop_screenshot', { window: '7' });
  expect(shot).toContain('cannot see images');
  expect(sendImage).not.toHaveBeenCalled();
  const actPromise = desktop.call('2', 'desktop_click', { window: '7', x: 0.5, y: 0.5, reason: 'Click' });
  await vi.advanceTimersByTimeAsync(300);
  const result = await actPromise;
  expect(result).toContain('Clicked.');
  expect(result).toContain('[e1] Button "OK"');
  expect(sendImage).not.toHaveBeenCalled();
  expect(commands('mcp_desktop_live_frame')).toHaveLength(0);
  desktop.close();
});

it('limits desktop tools to observe/annotate in delegate mode and exposes full action tools in direct mode', () => {
  const delegateVision = voiceDesktopToolsFor(true, false).map((t) => t.name);
  expect(delegateVision).toEqual(['desktop_list_windows', 'desktop_screenshot', 'desktop_ui_tree', 'desktop_find', 'desktop_annotate']);
  const delegateNoVision = voiceDesktopToolsFor(false, false).map((t) => t.name);
  expect(delegateNoVision).toEqual(['desktop_list_windows', 'desktop_ui_tree', 'desktop_find', 'desktop_annotate']);

  const directVision = voiceDesktopToolsFor(true, true).map((t) => t.name);
  expect(directVision).toContain('desktop_screenshot');
  expect(directVision).toContain('desktop_actions');
  expect(directVision).toContain('desktop_click');

  const directPrompt = screenVoiceInstructions('Dash', false, true, 'direct');
  expect(directPrompt).toContain('direct screen control');
  expect(directPrompt).toContain('desktop_actions');
  const delegatePrompt = screenVoiceInstructions('Dash', false, true, 'delegate');
  expect(delegatePrompt).toContain('calling send_to_agent');
  expect(delegatePrompt).not.toContain('single desktop_actions call');
});
