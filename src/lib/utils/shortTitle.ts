/** `text` cut to `max` characters at a word end, never through a word unless it is one long word. */
export function shortTitle(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max / 3 ? cut.slice(0, space) : clean.slice(0, max)).replace(/[\s,;:.\-–—(]+$/, '');
}
