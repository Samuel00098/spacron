export type SpacronLinkKind = 'thread' | 'bot' | 'project' | 'arena';

export type SpacronLink = {
  kind: SpacronLinkKind;
  target: string;
};

export type SpacronLinkRow = {
  id: string;
  title: string;
  bot?: boolean;
};

export type SpacronLinkProject = {
  id: string;
  name: string;
  path?: string;
};

export type SpacronLinkArenaRun = {
  id: string;
};

export type ResolvedSpacronTarget<
  TRow extends SpacronLinkRow = SpacronLinkRow,
  TProject extends SpacronLinkProject = SpacronLinkProject,
> =
  | { kind: 'thread'; id: string; row: TRow | null }
  | { kind: 'bot'; id: string; row: TRow | null }
  | { kind: 'project'; project: TProject }
  | { kind: 'arena'; runId: string | null };

const SCHEME_RE = /^spacron-(thread|bot|project|arena):\/\/(.*)$/i;

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseSpacronLink(href: string): SpacronLink | null {
  const match = SCHEME_RE.exec(href.trim());
  if (!match) return null;
  const kind = match[1].toLowerCase() as SpacronLinkKind;
  const decoded = safeDecode(match[2]).trim();
  const target = kind === 'project' ? decoded : decoded.replace(/\/+$/, '');
  return { kind, target };
}

export function resolveSpacronTarget<
  TRow extends SpacronLinkRow,
  TProject extends SpacronLinkProject,
  TRun extends SpacronLinkArenaRun,
>(
  href: string,
  sources: {
    rows: readonly TRow[];
    hiddenBots?: readonly TRow[];
    projects: readonly TProject[];
    arenaRuns: readonly TRun[];
  },
): ResolvedSpacronTarget<TRow, TProject> | null {
  const parsed = parseSpacronLink(href);
  if (!parsed) return null;

  if (parsed.kind === 'thread') {
    if (!parsed.target) return null;
    const needle = norm(parsed.target);
    const threads = sources.rows.filter((r) => !r.bot);
    const matched =
      threads.find((r) => r.id === parsed.target)
      ?? threads.find((r) => norm(r.title) === needle)
      ?? threads.find((r) => norm(r.title).includes(needle))
      ?? null;
    return { kind: 'thread', id: matched?.id ?? parsed.target, row: matched };
  }

  if (parsed.kind === 'bot') {
    if (!parsed.target) return null;
    const needle = norm(parsed.target);
    const bots = [...sources.rows.filter((r) => r.bot), ...(sources.hiddenBots ?? [])];
    const matched =
      bots.find((b) => b.id === parsed.target)
      ?? bots.find((b) => norm(b.title) === needle)
      ?? bots.find((b) => norm(b.title).includes(needle))
      ?? null;
    return { kind: 'bot', id: matched?.id ?? parsed.target, row: matched };
  }

  if (parsed.kind === 'project') {
    const needle = norm(parsed.target);
    if (!needle) return null;
    const matched =
      sources.projects.find((p) => p.id === parsed.target)
      ?? sources.projects.find((p) => norm(p.name) === needle)
      ?? sources.projects.find((p) => p.path && norm(p.path) === needle)
      ?? sources.projects.find((p) => norm(p.name).includes(needle));
    return matched ? { kind: 'project', project: matched } : null;
  }

  if (!parsed.target) {
    return { kind: 'arena', runId: null };
  }
  const matched = sources.arenaRuns.find((r) => r.id === parsed.target);
  return { kind: 'arena', runId: matched?.id ?? parsed.target };
}
