/**
 * One start at a time per pane.
 *
 * An adapter registers a pane in its `sessions` map only after several awaits
 * (account env, MCP config, spawning the CLI). A plain `sessions.has` check at
 * the top therefore lets two starts that arrive close together both through,
 * and each spawns its own agent process: one is orphaned, and for ACP agents
 * the later reply wrote its session id onto the other process ("session not
 * found" on every turn). A second start for a pane now joins the first.
 */
export function createStartGate() {
  const inFlight = new Map<number, Promise<void>>();
  return function run(paneId: number, started: () => boolean, start: () => Promise<void>): Promise<void> {
    if (started()) return Promise.resolve();
    const pending = inFlight.get(paneId);
    if (pending) return pending;
    const attempt = start().finally(() => {
      if (inFlight.get(paneId) === attempt) inFlight.delete(paneId);
    });
    inFlight.set(paneId, attempt);
    return attempt;
  };
}
