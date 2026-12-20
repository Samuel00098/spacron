export type ArenaFileResult =
  | { kind: 'folder'; entries: { name: string; folder: boolean }[] }
  | { kind: 'text'; text: string; previewHtml?: string }
  | { kind: 'image'; uri: string };

export async function initialOutput(root: ArenaFileResult, read: (path: string) => Promise<ArenaFileResult>) {
  if (root.kind !== 'folder') return '';
  const index = (folder: ArenaFileResult) => folder.kind === 'folder'
    ? folder.entries.find(e => !e.folder && /^index\.html?$/i.test(e.name))?.name : undefined;
  const direct = index(root);
  if (direct) return direct;
  for (const name of ['dist', 'build', 'out']) {
    if (!root.entries.some(e => e.folder && e.name === name)) continue;
    const sub = await read(name).catch(() => null);
    const entry = sub && index(sub);
    if (entry) return name + '/' + entry;
  }
  const files = root.entries.filter(e => !e.folder && !e.name.startsWith('.'));
  return files.find(e => /\.html?$/i.test(e.name))?.name
    ?? files.find(e => /\.(png|jpe?g|webp|gif)$/i.test(e.name))?.name ?? '';
}
