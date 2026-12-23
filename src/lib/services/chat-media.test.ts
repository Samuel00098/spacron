import { describe, expect, it } from 'vitest';
import { mediaByItem, mediaFromReply, mediaFromTool, replyMedia, turnMedia } from './chat-media';

const tool = (toolOutput: string, extra = {}) => ({ id: 't', kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__generate_image', toolOutput, toolStatus: 'done', ...extra });
const say = (id: string, text: string) => ({ type: 'assistant', item: { id, kind: 'assistant', text } });
const user = { type: 'user', item: { id: 'u', kind: 'user', text: 'go' } };

describe('mediaFromTool', () => {
  it('reads the saved file, plain or as JSON', () => {
    expect(mediaFromTool(tool('Saved the image to C:\\my work\\generations\\cat.png\nProvider: x'))).toEqual([{ path: 'C:\\my work\\generations\\cat.png', kind: 'image' }]);
    expect(mediaFromTool(tool('[{"text":"Saved the video to C:\\\\w\\\\generations\\\\a.mp4\\nProvider: x"}]'.replace('\n', '\\n'), { toolName: 'generate_video' })))
      .toEqual([{ path: 'C:\\w\\generations\\a.mp4', kind: 'video' }]);
    expect(mediaFromTool(tool('Saved the image to /w/a.png"}]'))).toEqual([{ path: '/w/a.png', kind: 'image' }]);
  });
  it('takes links from other media tools, and nothing from failures or other tools', () => {
    expect(mediaFromTool(tool('{"url":"https://cdn.x.com/a/b.mp4?sig=1"}'))).toEqual([{ path: 'https://cdn.x.com/a/b.mp4?sig=1', kind: 'video' }]);
    expect(mediaFromTool(tool('Saved the image to /a.png', { toolStatus: 'error' }))).toEqual([]);
    expect(mediaFromTool(tool('/a.png', { toolName: 'shell' }))).toEqual([]);
  });
});

describe('mediaFromReply', () => {
  const paths = (text: string) => mediaFromReply(text).map((ref) => ref.path);
  it('finds links, inline code and full paths', () => {
    expect(paths('See [the clip](<out/my clip.mp4>), `shots/a.png` and C:\\w\\my pics\\b.jpg.')).toEqual(['out/my clip.mp4', 'shots/a.png', 'C:\\w\\my pics\\b.jpg']);
    expect(paths('![demo](demo.webm)')).toEqual(['demo.webm']);
  });
  it('leaves embedded pictures, code blocks, patterns, commands and page links alone', () => {
    expect(paths('![a](a.png)\n```\n/w/x.png\n```\n`*.png` `cp a.png b/c.png` https://x.com/y.png notes.md')).toEqual([]);
  });
});

describe('turnMedia', () => {
  it('puts a turn\'s media on its last reply, once each', () => {
    const media = turnMedia([user, say('a1', '![x](mid.png)'), { type: 'activity' as const, id: 'act', items: [tool('Saved the image to /w/generations/cat.png')] }, say('a2', 'Saved as `generations/cat.png`')]);
    expect([...media]).toEqual([['a2', [{ path: '/w/generations/cat.png', kind: 'image' }, { path: 'mid.png', kind: 'image' }]]]);
  });
  it('skips what the reply embeds, and uses the activity while there is no reply', () => {
    const act = { type: 'activity' as const, id: 'act', items: [tool('Saved the image to /w/generations/cat.png')] };
    expect(turnMedia([user, act, say('a', '![cat](generations/cat.png)')]).size).toBe(0);
    expect([...turnMedia([user, act]).keys()]).toEqual(['act']);
  });
});

it('gives one reply its files once, and embeds only where the text cannot show them', () => {
  const text = 'Made ![one](one.png), [two](out/two.png) and `out/two.png`.';
  expect(replyMedia(text)).toEqual([{ path: 'out/two.png', kind: 'image' }]);
  expect(replyMedia(text, true).map((ref) => ref.path)).toEqual(['one.png', 'out/two.png']);
});

describe('mediaByItem', () => {
  const item = (id: string, kind: string, text = '', extra = {}) => ({ id, kind, text, ...extra });
  it('puts a turn\'s media on its last reply and lists every file it may load', () => {
    const { media, files } = mediaByItem([
      item('u1', 'user', 'draw `C:\\secret.png`'), { ...tool('Saved the image to /w/generations/cat.png'), id: 't1' },
      item('p1', 'progress', 'Working'), item('a1', 'assistant', 'Done ![chart](out/my%20chart.svg)'),
      item('u2', 'user', 'again'), { ...tool('Saved the video to /w/generations/a.mp4', { toolName: 'generate_video' }), id: 't2' }, item('t3', 'tool'),
    ]);
    expect([...media]).toEqual([
      ['a1', [{ path: '/w/generations/cat.png', kind: 'image' }]],
      ['t3', [{ path: '/w/generations/a.mp4', kind: 'video' }]],
    ]);
    expect([...files].sort()).toEqual(['/w/generations/a.mp4', '/w/generations/cat.png', 'out/my chart.svg', 'out/my%20chart.svg']);
  });
  it('stays quick on a long chat, which the phone asks for every second', () => {
    const items = Array.from({ length: 5000 }, (_, i) => item(String(i), i % 10 ? (i % 2 ? 'tool' : 'assistant') : 'user', 'Some words about `src/a.ts` and [a page](https://x.com). '.repeat(20)));
    const started = performance.now();
    mediaByItem(items);
    const took = performance.now() - started;
    console.log('mediaByItem 5000:', Math.round(took), 'ms');
    expect(took).toBeLessThan(500);
  });
});
