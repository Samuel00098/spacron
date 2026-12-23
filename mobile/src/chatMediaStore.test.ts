import { describe, expect, it } from 'vitest';
import { base64Bytes, pictureStore, queue, type MediaLoad } from './chatMediaStore';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('queue', () => {
  it('never runs more than its limit', async () => {
    const run = queue(2);
    let now = 0, most = 0;
    await Promise.all(Array.from({ length: 7 }, () => run(async () => {
      most = Math.max(most, now += 1);
      await tick();
      now -= 1;
    })));
    expect(most).toBe(2);
  });
});

describe('pictureStore', () => {
  it('loads each picture once and drops the one unused longest', async () => {
    const asked: string[] = [];
    const load: MediaLoad = async path => { asked.push(path); return { kind: 'image', uri: path.repeat(4) }; };
    const store = pictureStore(8);
    await Promise.all([store.get('a', 'a', load), store.get('a', 'a', load)]);
    await store.get('b', 'b', load);
    await store.get('a', 'a', load);
    await store.get('c', 'c', load);
    expect(asked).toEqual(['a', 'b', 'c']);
    expect([store.peek('a'), store.peek('b'), store.peek('c')]).toEqual(['aaaa', null, 'cccc']);
  });

  it('asks again after a lost connection, but not for a missing file', async () => {
    let asked = 0;
    const store = pictureStore();
    const fail = (message: string): MediaLoad => async () => { asked += 1; throw new Error(message); };
    await store.get('a', 'a', fail('offline'));
    await store.get('a', 'a', fail('not found'));
    await store.get('a', 'a', fail('not found'));
    expect(asked).toBe(2);
  });
});

it('decodes base64 bytes', () => {
  expect([...base64Bytes('AP8Q')]).toEqual([0, 255, 16]);
});
