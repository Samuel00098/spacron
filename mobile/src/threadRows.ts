// Poll responses contain plain JSON. Compare without serializing large images
// or HTML previews, and retain the existing state on a no-op refresh.
function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((value, i) => equalValue(value, b[i]));
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) &&
    equalValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

export function stableValue<T>(previous: T, next: T): T {
  return equalValue(previous, next) ? previous : next;
}

export function reconcileRows<T extends { id: string }>(previous: T[], next: T[]): T[] {
  let changed = previous.length !== next.length;
  let byId: Map<string, T> | undefined;
  const rows = next.map((item, i) => {
    let prior: T | undefined = previous[i];
    if (prior && prior.id !== item.id) {
      byId ??= new Map(previous.map(row => [row.id, row]));
      prior = byId.get(item.id);
    }
    const row = prior && equalValue(prior, item) ? prior : item;
    if (row !== previous[i]) changed = true;
    return row;
  });
  return changed ? rows : previous;
}

// FlatList is inverted. Keep the last message at index zero, but preserve the
// chronological order of calls inside each activity strip.
export function newestFirst<T extends { kind: string }>(messages: readonly T[]) {
  const rows: (T & { calls?: T[] })[] = [];
  let calls: T[] | undefined;
  for (const message of messages) {
    if (message.kind !== 'activity') {
      calls = undefined;
      rows.push(message);
    } else if (calls) {
      calls.push(message);
    } else {
      calls = [message];
      rows.push({ ...message, calls });
    }
  }
  return rows.reverse();
}
