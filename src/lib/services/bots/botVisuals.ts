/**
 * Put the pages a bot saved during a run above its answer, as project chats do
 * with `html_render`. One the answer already places is left where it is.
 */
export function withSavedVisuals(reply: string, files: string[] | undefined): string {
  const lines = (files ?? [])
    .filter((file) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/.test(file) && !reply.includes(`file="${file}"`))
    .map((file) => `::spacron-visual{file="${file}"}`);
  return lines.length ? `${lines.join('\n')}\n\n${reply}` : reply;
}
