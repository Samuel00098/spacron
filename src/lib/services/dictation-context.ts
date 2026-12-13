// Only resolve explicit, same-kind corrections in prose. Leave ambiguous
// revisions and quoted material for the optional language model.
export function correctDictation(text: string) {
  if (/["“”`]/.test(text)) return text;
  const day = '(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day';
  const time = '(?:1[0-2]|[1-9])(?::[0-5]\\d)?[ ]?[ap]m';
  for (const kind of [day, time]) {
    const revision = new RegExp(
      '\\b' + kind + '[, ]+(?:actually|no,? wait|I meant|make that)[, ]+(' + kind + ')\\b', 'gi');
    text = text.replace(revision, '$1');
  }
  return text;
}

// Match only explicitly named code constructs. Never send editor contents
// to speech providers or replace ordinary phrases such as "file cache".
export function restoreCodeNames(text: string, symbols: string[]) {
  const names = new Map<string, string | null>();
  for (const symbol of symbols) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(symbol)) continue;
    const key = symbol.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_+/g, ' ').toLowerCase();
    if (!key.includes(' ')) continue;
    names.set(key, names.has(key) ? null : symbol);
  }
  const keys = [...names.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  const pattern = new RegExp('\\b((?:function|variable|method|class|component|property|interface) (?:called |named )?)(' +
    keys.join('|') + ')\\b', 'gi');
  return text.replace(pattern, (_, prefix, spoken) => prefix + (names.get(spoken.toLowerCase()) ?? spoken));
}
