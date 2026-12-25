/** How much sound to judge by: long enough to hold both a voice and its gaps. */
const WINDOW_MS = 5_000;
/** Quieter than this is never a voice. */
const SILENT = 0.002;

/**
 * How long the speaker has been quiet, judged against their own voice and the
 * room. A fixed level mistakes a fan, or a microphone that turns itself up, for
 * someone still talking, and then the end of the words never comes.
 *
 * Call the result with each loudness reading; it returns milliseconds of quiet.
 */
export function createQuietMeter(): (level: number, now: number) => number {
  const heard: { level: number; at: number }[] = [];
  let voiceAt: number | null = null;
  return (level, now) => {
    heard.push({ level, at: now });
    while (heard[0].at < now - WINDOW_MS) heard.shift();
    voiceAt ??= now;
    const sorted = heard.map((entry) => entry.level).sort((a, b) => a - b);
    const room = sorted[Math.floor(sorted.length * 0.1)];
    const voice = sorted[Math.floor(sorted.length * 0.95)];
    // The last few readings together, so a click is not a word.
    const last = heard.slice(-3);
    const recent = last.reduce((sum, entry) => sum + entry.level, 0) / last.length;
    // A voice rises and falls. Sound that stays level is only the room.
    if (recent > SILENT && voice > room * 2 && recent > room + (voice - room) * 0.25) voiceAt = now;
    return now - voiceAt;
  };
}
