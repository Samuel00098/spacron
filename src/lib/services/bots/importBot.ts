export function readBotProfile(source: string, filename: string) {
  const fallback = filename.replace(/\.[^.]+$/, '');
  if (!/\.json$/i.test(filename)) {
    if (!source.trim()) throw Error('The instructions file is empty.');
    return { name: fallback, instructions: source.trim(), soul: '', starters: [] as string[] };
  }
  const parsed = JSON.parse(source);
  const data = parsed?.data ?? parsed;
  const field = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && !!v.trim())?.trim() ?? '';
  const instructions = field(data?.instructions, data?.systemPrompt, data?.system_prompt, data?.prompt, data?.description);
  if (!instructions) throw Error('Expected JSON with instructions, a system prompt or a description.');
  const starters = data.starterPrompts ?? data.conversation_starters;
  return {
    name: field(data.name, fallback), instructions, soul: field(data.soul, data.personality),
    starters: Array.isArray(starters) ? starters.filter((v): v is string => typeof v === 'string') : [],
  };
}
