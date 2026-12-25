import { expect, it } from 'vitest';
import { createQuietMeter } from './speech-end';

const STEP = 85;
/** Uneven, repeatable, and about `level` loud. */
const noise = (level: number, i: number) => level * (0.85 + 0.3 * ((i * 7919) % 101) / 101);
/** Syllables with short dips between them. */
const speech = (level: number, room: number, i: number) => Math.max(noise(room, i), level * [0.5, 1, 0.8, 0.15, 0.7, 0.9, 0.3][i % 7]);

function play(room: number, voice: number, speakMs: number) {
  const meter = createQuietMeter();
  let now = 0;
  let i = 0;
  let longestInSpeech = 0;
  for (; now < 1_500; now += STEP) meter(noise(room, i += 1), now);
  for (const end = now + speakMs; now < end; now += STEP) longestInSpeech = Math.max(longestInSpeech, meter(speech(voice, room, i += 1), now));
  const stopped = now;
  while (meter(noise(room, i += 1), now) < 1_300 && now < stopped + 20_000) now += STEP;
  return { longestInSpeech, tookMs: now - stopped };
}

it.each([
  ['a silent room', 0.0005, 0.08, 4_000],
  ['a fan', 0.012, 0.09, 4_000],
  ['a loud room', 0.03, 0.12, 4_000],
  ['a quiet speaker', 0.003, 0.015, 4_000],
  ['a few words', 0.012, 0.09, 900],
  ['a long task', 0.012, 0.09, 30_000],
])('hears the end of the words, and not before: %s', (_name, room, voice, speakMs) => {
  const { longestInSpeech, tookMs } = play(room, voice, speakMs);
  expect(longestInSpeech).toBeLessThan(1_300);
  expect(tookMs).toBeLessThan(1_900);
});
