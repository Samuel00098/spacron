import assets from './brand-assets.generated.json';

type Asset = { uri: string; tint: boolean };
const AGENT_ASSETS: Record<string, Asset> = assets.agents;
const AGENT_KEYS = Object.keys(AGENT_ASSETS);

const normalize = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

// Build an index dynamically from the generated asset catalog — zero hardcoded agent lists.
const NORMALIZED_KEYS = new Map<string, string>();
const STEM_KEYS = new Map<string, string>();
for (const key of AGENT_KEYS) {
  NORMALIZED_KEYS.set(normalize(key), key);
  const stem = key.replace(/-(?:agent|cli|code)$/i, '');
  if (stem && stem !== key && !STEM_KEYS.has(stem)) STEM_KEYS.set(stem, key);
}

/**
 * Automatically resolve any agent/provider identifier or display name to its
 * bundled asset key in `brand-assets.generated.json`, with zero hardcoded lists.
 */
export function resolveAgentBrandKey(brand?: string | null, name?: string | null): string | null {
  const candidates = [brand, name].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  for (const raw of candidates) {
    const lower = raw.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(AGENT_ASSETS, lower)) return lower;
    const norm = normalize(lower);
    const exactNorm = NORMALIZED_KEYS.get(norm);
    if (exactNorm) return exactNorm;
    const byStem = STEM_KEYS.get(lower) ?? STEM_KEYS.get(norm);
    if (byStem) return byStem;
    // Match against word tokens (e.g. "Claude Code" -> "claude", "GitHub Copilot" -> "copilot").
    for (const token of lower.split(/[^a-z0-9]+/).filter(Boolean)) {
      if (Object.prototype.hasOwnProperty.call(AGENT_ASSETS, token)) return token;
      const tokenStem = STEM_KEYS.get(token);
      if (tokenStem) return tokenStem;
    }
  }
  return null;
}

export function getAgentAsset(brand?: string | null, name?: string | null): Asset | undefined {
  const key = resolveAgentBrandKey(brand, name);
  return key ? AGENT_ASSETS[key] : undefined;
}
