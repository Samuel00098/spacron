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
