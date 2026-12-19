/**
 * Local integrations marketplace: a curated catalog matched against project
 * package manifests and config files. Loading and filtering are local with
 * zero model and network calls. A package-registry lookup happens only when the
 * user explicitly clicks "Check registry" for one package.
 */
import { backendInvoke } from '$lib/services/backend';
import { defaultDeploymentHttp, type DeploymentHttp } from '$lib/services/deployment';
import { joinPath, listProjectTree } from '$lib/services/time-machine';

export type MarketplaceCategory =
  | 'deploy'
  | 'testing'
  | 'quality'
  | 'monitoring'
  | 'backend'
  | 'workflow';

export interface MarketplaceCatalogItem {
  id: string;
  name: string;
  category: MarketplaceCategory;
  description: string;
  /** Package to query on the registry, when it is an npm package. */
  packageName: string | null;
  /** Root-level config files whose presence counts as installed/configured. */
  markers: string[];
  /** Path prefixes (e.g. CI workflows) whose presence counts as configured. */
  markerPrefixes?: string[];
  /** Dependency names (npm/Cargo/Python) whose presence counts as installed. */
  dependencyNames: string[];
  installHint: string;
  docsUrl: string;
}

export const MARKETPLACE_CATALOG: readonly MarketplaceCatalogItem[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'deploy',
    description: 'Deploy static and full-stack apps through Vercel deploy hooks and API tokens.',
    packageName: null,
    markers: ['vercel.json'],
    dependencyNames: ['vercel'],
    installHint: 'Add vercel.json at the project root or connect the repo in Vercel.',
    docsUrl: 'https://vercel.com/docs/deploy-hooks',
  },
  {
    id: 'netlify',
    name: 'Netlify',
    category: 'deploy',
    description: 'Netlify build configuration and provider build API / build hooks.',
    packageName: null,
    markers: ['netlify.toml'],
    dependencyNames: ['netlify-cli', 'netlify'],
    installHint: 'Add netlify.toml at the project root.',
    docsUrl: 'https://docs.netlify.com/configure-builds/file-based-configuration/',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers / Pages',
    category: 'deploy',
    description: 'Wrangler configuration for Cloudflare Workers and Pages projects.',
    packageName: 'wrangler',
    markers: ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'],
    dependencyNames: ['wrangler'],
    installHint: 'npm i -D wrangler && npx wrangler init',
    docsUrl: 'https://developers.cloudflare.com/workers/wrangler/',
  },
  {
    id: 'docker',
    name: 'Docker',
    category: 'deploy',
    description: 'Container build configuration with a Dockerfile or Compose file.',
    packageName: null,
    markers: ['Dockerfile', 'docker-compose.yml', 'compose.yaml'],
    dependencyNames: [],
    installHint: 'Add a Dockerfile at the project root.',
    docsUrl: 'https://docs.docker.com/',
  },
  {
    id: 'github-actions',
    name: 'GitHub Actions',
    category: 'workflow',
    description: 'CI workflows under .github/workflows.',
    packageName: null,
    markers: [],
    markerPrefixes: ['.github/workflows/'],
    dependencyNames: [],
    installHint: 'Add a workflow YAML under .github/workflows/.',
    docsUrl: 'https://docs.github.com/actions',
  },
  {
    id: 'vitest',
    name: 'Vitest',
    category: 'testing',
    description: 'Fast Vite-native unit and integration test runner.',
    packageName: 'vitest',
    markers: ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mts'],
    dependencyNames: ['vitest'],
    installHint: 'npm i -D vitest',
    docsUrl: 'https://vitest.dev/',
  },
  {
    id: 'playwright',
    name: 'Playwright',
    category: 'testing',
    description: 'Browser end-to-end testing (separate from Spacron local saved-test replay).',
    packageName: '@playwright/test',
    markers: ['playwright.config.ts', 'playwright.config.js'],
    dependencyNames: ['@playwright/test', 'playwright'],
    installHint: 'npm i -D @playwright/test && npx playwright install',
    docsUrl: 'https://playwright.dev/',
  },
  {
    id: 'typescript',
    name: 'TypeScript',
    category: 'quality',
    description: 'Static type checking for JavaScript/TypeScript projects.',
    packageName: 'typescript',
    markers: ['tsconfig.json'],
    dependencyNames: ['typescript'],
    installHint: 'npm i -D typescript',
    docsUrl: 'https://www.typescriptlang.org/',
  },
  {
    id: 'eslint',
    name: 'ESLint',
    category: 'quality',
    description: 'Linting for JavaScript and TypeScript.',
    packageName: 'eslint',
    markers: ['eslint.config.js', 'eslint.config.mjs', '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json'],
    dependencyNames: ['eslint'],
    installHint: 'npm i -D eslint',
    docsUrl: 'https://eslint.org/',
  },
  {
    id: 'prettier',
    name: 'Prettier',
    category: 'quality',
    description: 'Opinionated code formatter.',
    packageName: 'prettier',
    markers: ['.prettierrc', '.prettierrc.json', 'prettier.config.js', 'prettier.config.mjs'],
    dependencyNames: ['prettier'],
    installHint: 'npm i -D prettier',
    docsUrl: 'https://prettier.io/',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    category: 'monitoring',
    description: 'Error and performance monitoring SDK.',
    packageName: '@sentry/react',
    markers: [],
    dependencyNames: ['@sentry/react', '@sentry/browser', '@sentry/node', 'sentry-sdk'],
    installHint: 'npm i @sentry/react',
    docsUrl: 'https://docs.sentry.io/',
  },
  {
    id: 'posthog',
    name: 'PostHog',
    category: 'monitoring',
    description: 'Product analytics and session insights.',
    packageName: 'posthog-js',
    markers: [],
    dependencyNames: ['posthog-js', 'posthog-node', 'posthog'],
    installHint: 'npm i posthog-js',
    docsUrl: 'https://posthog.com/docs',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'backend',
    description: 'Postgres, auth and storage client library.',
    packageName: '@supabase/supabase-js',
    markers: ['supabase/config.toml'],
    dependencyNames: ['@supabase/supabase-js', 'supabase'],
    installHint: 'npm i @supabase/supabase-js',
    docsUrl: 'https://supabase.com/docs',
  },
  {
    id: 'prisma',
    name: 'Prisma',
    category: 'backend',
    description: 'Type-safe database ORM and migrations.',
    packageName: 'prisma',
    markers: ['prisma/schema.prisma'],
    dependencyNames: ['prisma', '@prisma/client'],
    installHint: 'npm i -D prisma && npm i @prisma/client',
    docsUrl: 'https://www.prisma.io/docs',
  },
  {
    id: 'tailwindcss',
    name: 'Tailwind CSS',
    category: 'quality',
    description: 'Utility-first CSS framework.',
    packageName: 'tailwindcss',
    markers: ['tailwind.config.js', 'tailwind.config.ts', 'tailwind.config.cjs'],
    dependencyNames: ['tailwindcss'],
    installHint: 'npm i -D tailwindcss',
    docsUrl: 'https://tailwindcss.com/docs',
  },
];

export interface MarketplaceInstallState {
  installed: boolean;
  via: string[];
}

export interface MarketplaceScanInput {
  paths: string[];
  dependencies: string[];
}

/**
 * Match the curated catalog against local manifest paths and dependency names.
 * Pure, deterministic and offline.
 */
export function detectMarketplaceInstalled(
  input: MarketplaceScanInput,
): Record<string, MarketplaceInstallState> {
  const paths = input.paths.map((path) => path.replace(/\\/g, '/'));
  const rootFiles = new Set(
    paths.filter((path) => !path.includes('/')).map((path) => path.toLowerCase()),
  );
  const depSet = new Set(input.dependencies.map((dep) => dep.toLowerCase()));
  const out: Record<string, MarketplaceInstallState> = {};
  for (const item of MARKETPLACE_CATALOG) {
    const via: string[] = [];
    for (const marker of item.markers) {
      if (rootFiles.has(marker.toLowerCase()) || paths.some((path) => path.toLowerCase() === marker.toLowerCase())) {
        via.push(marker);
      }
    }
    for (const prefix of item.markerPrefixes ?? []) {
      const match = paths.find((path) => path.toLowerCase().startsWith(prefix.toLowerCase()));
      if (match) via.push(match);
    }
    for (const dep of item.dependencyNames) {
      if (depSet.has(dep.toLowerCase())) via.push(dep);
    }
    out[item.id] = { installed: via.length > 0, via: Array.from(new Set(via)) };
  }
  return out;
}

/** Extract dependency names from common manifests, best-effort and local. */
export function extractDependencyNames(files: Record<string, string>): string[] {
  const names = new Set<string>();
  const pkgRaw = files['package.json'];
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const group = pkg[field];
        if (group && typeof group === 'object') {
          for (const dep of Object.keys(group as Record<string, unknown>)) names.add(dep);
        }
      }
    } catch {
      // ignore malformed manifest
    }
  }
  const cargoRaw = files['Cargo.toml'];
  if (cargoRaw) {
    let inDeps = false;
    for (const raw of cargoRaw.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const header = line.match(/^\[([^\]]+)\]$/);
      if (header) {
        inDeps = /(?:^|\.)(dependencies|dev-dependencies)$/.test(header[1].trim());
        continue;
      }
      if (inDeps) {
        const m = line.match(/^([A-Za-z0-9_-]+)\s*=/);
        if (m) names.add(m[1]);
      }
    }
  }
  const reqRaw = files['requirements.txt'];
  if (reqRaw) {
    for (const raw of reqRaw.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('-')) continue;
      const m = line.match(/^([A-Za-z0-9_.-]+)/);
      if (m) names.add(m[1]);
    }
  }
  return Array.from(names).sort();
}

export interface MarketplaceScan {
  installed: Record<string, MarketplaceInstallState>;
  dependencies: string[];
}

export async function scanMarketplace(rootPath: string): Promise<MarketplaceScan> {
  if (!rootPath) {
    return {
      installed: detectMarketplaceInstalled({ paths: [], dependencies: [] }),
      dependencies: [],
    };
  }
  const tree = await listProjectTree(rootPath, { maxFiles: 4000 });
  const paths = tree.map((file) => file.path);
  const files: Record<string, string> = {};
  for (const manifest of ['package.json', 'Cargo.toml', 'requirements.txt']) {
    if (!paths.includes(manifest)) continue;
    try {
      const content = await backendInvoke<string>('fs_read_file', {
        path: joinPath(rootPath, manifest),
      });
      if (typeof content === 'string') files[manifest] = content;
    } catch {
      // Missing/unreadable manifest is simply absent from detection.
    }
  }
  const dependencies = extractDependencyNames(files);
  return {
    installed: detectMarketplaceInstalled({ paths, dependencies }),
    dependencies,
  };
}

export interface NpmRegistryInfo {
  name: string;
  version: string;
  description: string;
  license: string | null;
  homepage: string | null;
  deprecated: boolean;
}

const NPM_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** Parse the `latest` document from registry.npmjs.org. */
export function parseNpmRegistryPayload(raw: string): NpmRegistryInfo | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed.name !== 'string' || typeof parsed.version !== 'string') return null;
    return {
      name: parsed.name,
      version: parsed.version,
      description: typeof parsed.description === 'string' ? parsed.description : '',
      license: typeof parsed.license === 'string' ? parsed.license : null,
      homepage: typeof parsed.homepage === 'string' ? parsed.homepage : null,
      deprecated: typeof parsed.deprecated === 'string' && parsed.deprecated.length > 0,
    };
  } catch {
    return null;
  }
}

/**
 * Explicit package-registry lookup (one GET to registry.npmjs.org). The caller
 * must invoke this from a user click; nothing calls it on render.
 */
export async function fetchNpmRegistryInfo(
  packageName: string,
  http: DeploymentHttp = defaultDeploymentHttp,
): Promise<{ ok: boolean; info?: NpmRegistryInfo; error?: string }> {
  if (!NPM_NAME_PATTERN.test(packageName)) {
    return { ok: false, error: 'Not a valid npm package name.' };
  }
  try {
    const response = await http({
      method: 'GET',
      url: `https://registry.npmjs.org/${encodeURIComponent(packageName).replace('%40', '@').replace('%2F', '/')}/latest`,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return { ok: false, error: `npm registry returned HTTP ${response.status}.` };
    const info = parseNpmRegistryPayload(response.body);
    return info ? { ok: true, info } : { ok: false, error: 'Unexpected npm registry response.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
