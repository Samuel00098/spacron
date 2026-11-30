/**
 * Everything Claude Code loads for a project, including plugin servers and
 * claude.ai connectors, and Claude's own per-project switch for each. Asked of
 * a short-lived Claude so the names and the saved setting are the CLI's own.
 */
import { openAgentSession, withTimeout, type AcpSession } from '$lib/services/acp-transport';

export interface ClaudeMcpServer {
  name: string;
  status: string;
}

type Json = Record<string, unknown>;

async function withClaude<T>(cwd: string, work: (ask: (request: Json) => Promise<Json>) => Promise<T>): Promise<T> {
  const session: AcpSession = await openAgentSession('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], cwd, {});
  const waiting = new Map<string, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  let count = 0;
  try {
    const onFrame = (frame: Json) => {
      const response = frame.type === 'control_response' ? frame.response as Json | undefined : undefined;
      const pending = response && waiting.get(String(response.request_id));
      if (!response || !pending) return;
      if (response.subtype === 'error') pending.reject(new Error(String(response.error ?? 'Claude rejected the request')));
      else pending.resolve((response.response ?? {}) as Json);
    };
    // JSON frames arrive as notifications; the raw channel only carries what
    // did not parse there. Listen to both, as the chat does.
    await session.onNotification((frame) => onFrame(frame as unknown as Json));
    await session.onRawLine((line) => {
      try { onFrame(JSON.parse(line) as Json); } catch { /* not a frame */ }
    });
    const ask = async (request: Json) => {
      const id = `mcp-${++count}`;
      const answer = new Promise<Json>((resolve, reject) => waiting.set(id, { resolve, reject }));
      await session.writeRaw(`${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`);
      return withTimeout(answer, 45_000, 'Claude did not answer');
    };
    await ask({ subtype: 'initialize' });
    return await work(ask);
  } finally {
    await session.close().catch(() => undefined);
  }
}

const serversFrom = (response: Json): ClaudeMcpServer[] =>
  (Array.isArray(response.mcpServers) ? response.mcpServers as Json[] : [])
    .filter((server) => typeof server.name === 'string')
    .map((server) => ({ name: String(server.name), status: String(server.status ?? '') }));

export function listClaudeMcpServers(cwd: string): Promise<ClaudeMcpServer[]> {
  return withClaude(cwd, async (ask) => {
    // Connectors are fetched after start-up; an immediate answer misses them.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    return serversFrom(await ask({ subtype: 'mcp_status' }));
  });
}

export function setClaudeMcpServer(cwd: string, name: string, enabled: boolean): Promise<void> {
  return withClaude(cwd, async (ask) => {
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    try {
      await ask({ subtype: 'mcp_toggle', serverName: name, enabled });
    } catch (error) {
      // Switching on also connects, which fails for a server needing sign-in
      // even though the switch was saved. Only a server still off is a failure.
      const now = serversFrom(await ask({ subtype: 'mcp_status' })).find((server) => server.name === name);
      if (!now || (now.status === 'disabled') === enabled) throw error;
    }
  });
}
