/**
 * Deployment Center: manifest-driven provider detection, local deployment
 * plans, and explicit provider API actions.
 *
 * No network call happens on load, scan or render. A deploy request is only
 * built when the user presses a button; production requests additionally need
 * `confirmedProduction: true`. Provider tokens are accepted per call and never
 * persisted by this module (the UI keeps them in component state only).
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/tauri';
import { backendInvoke } from '$lib/services/backend';
import { joinPath, listProjectTree } from '$lib/services/time-machine';

export type DeploymentProviderId =
  | 'vercel'
  | 'netlify'
  | 'cloudflare'
  | 'fly'
  | 'render'
  | 'railway'
  | 'firebase'
  | 'docker'
  | 'static';

export type DeployEnvironment = 'preview' | 'production';

export interface DeploymentProviderDef {
  id: DeploymentProviderId;
  name: string;
  /** Root-level manifest/config filenames that indicate this provider. */
  manifestFiles: string[];
  /** Provider endpoint that accepts a bearer token check, when available. */
  verifyUrl: string | null;
  /** Provider deploy-hook URLs are accepted for explicit deploys. */
  supportsDeployHook: boolean;
  /** Direct provider build API that needs a token + site/project id. */
  apiDeploy?: { kind: 'netlify-site-build'; needs: 'siteId' };
  docsUrl: string;
  notes: string;
}

export const DEPLOYMENT_PROVIDERS: readonly DeploymentProviderDef[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    manifestFiles: ['vercel.json'],
    verifyUrl: 'https://api.vercel.com/v2/user',
    supportsDeployHook: true,
    docsUrl: 'https://vercel.com/docs/deploy-hooks',
    notes: 'Use a Vercel Deploy Hook URL, or verify a token here.',
  },
  {
    id: 'netlify',
    name: 'Netlify',
    manifestFiles: ['netlify.toml'],
    verifyUrl: 'https://api.netlify.com/api/v1/user',
    supportsDeployHook: true,
    apiDeploy: { kind: 'netlify-site-build', needs: 'siteId' },
    docsUrl: 'https://docs.netlify.com/api/get-start/',
    notes: 'Trigger a site build by token + Site ID, or use a build hook URL.',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Pages / Workers',
    manifestFiles: ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'],
    verifyUrl: 'https://api.cloudflare.com/client/v4/user/tokens/verify',
    supportsDeployHook: false,
    docsUrl: 'https://developers.cloudflare.com/pages/configuration/deploy-hooks/',
    notes: 'Verify a token here; a configured Deploy Hook URL can trigger builds where supported.',
  },
  {
    id: 'fly',
    name: 'Fly.io',
    manifestFiles: ['fly.toml'],
    verifyUrl: 'https://api.machines.dev/v1/apps',
    supportsDeployHook: false,
    docsUrl: 'https://fly.io/docs/',
    notes: 'Verify a token here. Deploys use flyctl unless a hook URL is configured.',
  },
  {
    id: 'render',
    name: 'Render',
    manifestFiles: ['render.yaml'],
    verifyUrl: null,
    supportsDeployHook: true,
    docsUrl: 'https://docs.render.com/deploy-hooks',
    notes: 'Use a Render Deploy Hook URL to trigger a deploy.',
  },
  {
    id: 'railway',
    name: 'Railway',
    manifestFiles: ['railway.json', 'railway.toml'],
    verifyUrl: null,
    supportsDeployHook: true,
    docsUrl: 'https://docs.railway.com/guides/deployments',
    notes: 'Use a Railway deploy hook URL, or deploy from the dashboard/CLI.',
  },
  {
    id: 'firebase',
    name: 'Firebase Hosting',
    manifestFiles: ['firebase.json'],
    verifyUrl: null,
    supportsDeployHook: false,
    docsUrl: 'https://firebase.google.com/docs/hosting',
    notes: 'Deploy with the Firebase CLI; no automatic action is started here.',
  },
  {
    id: 'docker',
    name: 'Container / Docker',
    manifestFiles: ['Dockerfile', 'docker-compose.yml', 'compose.yaml'],
    verifyUrl: null,
    supportsDeployHook: true,
    docsUrl: 'https://docs.docker.com/',
    notes: 'Build locally or configure your registry/container provider hook URL.',
  },
  {
    id: 'static',
    name: 'Static / Node project',
    manifestFiles: ['package.json'],
    verifyUrl: null,
    supportsDeployHook: true,
    docsUrl: 'https://docs.npmjs.com/cli/v10/commands/npm-run-script',
    notes: 'A package.json project without a specific provider config. Use a provider hook URL if you have one.',
  },
];

export function providerDef(id: DeploymentProviderId): DeploymentProviderDef | null {
  return DEPLOYMENT_PROVIDERS.find((provider) => provider.id === id) ?? null;
}

export interface ProviderDetection {
  provider: DeploymentProviderDef;
  manifests: string[];
}

/** Detect providers from root-level manifest paths. Pure and local. */
export function detectDeploymentProviders(paths: string[]): ProviderDetection[] {
  const rootFiles = new Set(
    paths
      .map((path) => path.replace(/\\/g, '/'))
      .filter((path) => !path.includes('/'))
      .map((path) => path.toLowerCase()),
  );
  const detections: ProviderDetection[] = [];
  for (const provider of DEPLOYMENT_PROVIDERS) {
    const manifests = provider.manifestFiles.filter((file) => rootFiles.has(file.toLowerCase()));
    if (manifests.length > 0) detections.push({ provider, manifests });
  }
  // A generic package.json detection is noise when a real provider config exists.
  const specific = detections.filter((item) => item.provider.id !== 'static');
  return specific.length > 0 ? specific : detections;
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'unknown';

export function detectPackageManager(paths: string[]): PackageManager {
  const rootFiles = new Set(
    paths
      .map((path) => path.replace(/\\/g, '/'))
      .filter((path) => !path.includes('/'))
      .map((path) => path.toLowerCase()),
  );
  if (rootFiles.has('pnpm-lock.yaml')) return 'pnpm';
  if (rootFiles.has('yarn.lock')) return 'yarn';
  if (rootFiles.has('bun.lockb') || rootFiles.has('bun.lock')) return 'bun';
  if (rootFiles.has('package-lock.json')) return 'npm';
  return rootFiles.has('package.json') ? 'npm' : 'unknown';
}

export interface PackageScriptsInfo {
  name: string | null;
  scripts: Record<string, string>;
  dependencies: string[];
}

export function parsePackageManifest(raw: string | null): PackageScriptsInfo | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const scripts: Record<string, string> = {};
    if (parsed.scripts && typeof parsed.scripts === 'object') {
      for (const [key, value] of Object.entries(parsed.scripts as Record<string, unknown>)) {
        if (typeof value === 'string' && value.trim()) scripts[key] = value.trim();
      }
    }
    const deps = new Set<string>();
    for (const field of ['dependencies', 'devDependencies']) {
      const group = parsed[field];
      if (group && typeof group === 'object') {
        for (const dep of Object.keys(group as Record<string, unknown>)) deps.add(dep);
      }
    }
    return {
      name: typeof parsed.name === 'string' ? parsed.name : null,
      scripts,
      dependencies: Array.from(deps).sort(),
    };
  } catch {
    return null;
  }
}

function runCommand(manager: PackageManager, script: string): string | null {
  if (manager === 'pnpm') return `pnpm run ${script}`;
  if (manager === 'yarn') return `yarn ${script}`;
  if (manager === 'bun') return `bun run ${script}`;
  if (manager === 'npm') return `npm run ${script}`;
  return null;
}

export interface DeploymentPlan {
  detected: ProviderDetection[];
  rootFiles: string[];
  packageManager: PackageManager;
  packageName: string | null;
  buildCommand: string | null;
  testCommand: string | null;
  deployScript: string | null;
  warnings: string[];
  /** Deterministic local summary; no model call. */
  summary: string;
}

export function buildDeploymentPlan(input: {
  paths: string[];
  packageJsonRaw?: string | null;
}): DeploymentPlan {
  const paths = input.paths.map((path) => path.replace(/\\/g, '/'));
  const rootFiles = paths.filter((path) => !path.includes('/')).sort();
  const detected = detectDeploymentProviders(paths);
  const packageManager = detectPackageManager(paths);
  const pkg = parsePackageManifest(input.packageJsonRaw ?? null);
  const buildCommand =
    pkg?.scripts.build && packageManager !== 'unknown'
      ? runCommand(packageManager, 'build')
      : null;
  const testCommand =
    pkg?.scripts.test && packageManager !== 'unknown'
      ? runCommand(packageManager, 'test')
      : null;
  const deployScript = pkg?.scripts.deploy
    ? packageManager !== 'unknown'
      ? runCommand(packageManager, 'deploy')
      : pkg.scripts.deploy
    : null;
  const warnings: string[] = [];
  if (detected.length === 0) {
    warnings.push('No deployment manifest found at the project root.');
  }
  if (!buildCommand && pkg) {
    warnings.push('package.json has no build script.');
  }
  if (detected.some((item) => item.provider.id === 'docker') && !paths.some((p) => p.toLowerCase() === 'dockerfile')) {
    warnings.push('Container config found without a root Dockerfile.');
  }
  const providerNames = detected.map((item) => item.provider.name).join(', ') || 'none detected';
  const summary = [
    `Detected providers: ${providerNames}.`,
    buildCommand ? `Suggested build: ${buildCommand}.` : 'No build command inferred.',
    testCommand ? `Suggested test: ${testCommand}.` : null,
    deployScript ? `package.json deploy script: ${deployScript}.` : null,
    warnings.length ? `Notes: ${warnings.join(' ')}` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    detected,
    rootFiles,
    packageManager,
    packageName: pkg?.name ?? null,
    buildCommand,
    testCommand,
    deployScript,
    warnings,
    summary,
  };
}

export async function scanDeploymentPlan(rootPath: string): Promise<DeploymentPlan> {
  if (!rootPath) return buildDeploymentPlan({ paths: [] });
  const tree = await listProjectTree(rootPath, { maxFiles: 4000 });
  const paths = tree.map((file) => file.path);
  let packageJsonRaw: string | null = null;
  if (paths.some((path) => path === 'package.json')) {
    try {
      packageJsonRaw = await backendInvoke<string>('fs_read_file', {
        path: joinPath(rootPath, 'package.json'),
      });
    } catch {
      // The plan still works without the package manifest; say so via warnings.
      packageJsonRaw = null;
    }
  }
  return buildDeploymentPlan({ paths, packageJsonRaw });
}

export interface DeploymentHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string | null;
}

export interface DeploymentHttpResponse {
  status: number;
  ok: boolean;
  body: string;
}

export type DeploymentHttp = (request: DeploymentHttpRequest) => Promise<DeploymentHttpResponse>;

interface TauriHttpResponse {
  status?: number;
  ok?: boolean;
  body?: string;
}

export const defaultDeploymentHttp: DeploymentHttp = async (request) => {
  if (isTauriRuntime()) {
    const response = await invoke<TauriHttpResponse>('http_send_request', {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body ?? null,
    });
    return {
      status: typeof response?.status === 'number' ? response.status : 0,
      ok: response?.ok === true,
      body: typeof response?.body === 'string' ? response.body : '',
    };
  }
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    ...(request.body != null ? { body: request.body } : {}),
  });
  return { status: response.status, ok: response.ok, body: await response.text() };
};

function checkHttpsUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export interface DeploymentVerifyResult {
  ok: boolean;
  supported: boolean;
  status?: number;
  error?: string;
}

/** Explicit token check against the provider's API. No call without a token. */
export async function verifyDeploymentToken(
  providerId: DeploymentProviderId,
  token: string,
  http: DeploymentHttp = defaultDeploymentHttp,
): Promise<DeploymentVerifyResult> {
  const def = providerDef(providerId);
  if (!def) return { ok: false, supported: false, error: 'Unknown deployment provider.' };
  if (!def.verifyUrl) {
    return {
      ok: false,
      supported: false,
      error: `${def.name} does not offer a token check here. Use a Deploy Hook URL or the provider's dashboard.`,
    };
  }
  const trimmed = token.trim();
  if (!trimmed) return { ok: false, supported: true, error: 'Enter a provider token first.' };
  try {
    const response = await http({
      method: 'GET',
      url: def.verifyUrl,
      headers: { Authorization: `Bearer ${trimmed}`, Accept: 'application/json' },
    });
    let detail = '';
    if (!response.ok) {
      try {
        const parsed = JSON.parse(response.body) as { message?: string; error?: string };
        detail = parsed.message || parsed.error || '';
      } catch {
        detail = response.body.slice(0, 200);
      }
    }
    return {
      ok: response.ok,
      supported: true,
      status: response.status,
      ...(response.ok ? {} : { error: detail || `Provider returned HTTP ${response.status}.` }),
    };
  } catch (err) {
    return {
      ok: false,
      supported: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface DeploymentRequest {
  provider: DeploymentProviderId;
  environment: DeployEnvironment;
  /** Must be explicitly true for production; ignored as confirmation for preview. */
  confirmedProduction: boolean;
  /** Session-only bearer token; never persisted. */
  token?: string;
  /** Netlify site id (required for direct site-build API). */
  siteId?: string;
  /** Provider Deploy Hook URL, when used. */
  deployHookUrl?: string;
  /** Optional git ref pinned for the deployment when the API supports it. */
  ref?: string;
}

export interface DeploymentOutcome {
  ok: boolean;
  /** True only when an HTTP request was actually issued. */
  requestIssued: boolean;
  error?: string;
  request?: { method: DeploymentHttpRequest['method']; url: string };
  status?: number;
  body?: string;
}

/**
 * Validate first and only then issue the provider request. Kept pure enough to
 * test with an injected `http` transport; no token is logged or stored.
 */
export async function executeDeployment(
  request: DeploymentRequest,
  http: DeploymentHttp = defaultDeploymentHttp,
): Promise<DeploymentOutcome> {
  const def = providerDef(request.provider);
  if (!def) return { ok: false, requestIssued: false, error: 'Unknown deployment provider.' };
  if (request.environment !== 'preview' && request.environment !== 'production') {
    return { ok: false, requestIssued: false, error: 'Choose preview or production.' };
  }
  if (request.environment === 'production' && request.confirmedProduction !== true) {
    return {
      ok: false,
      requestIssued: false,
      error: 'Production deploys need explicit confirmation before any request is sent.',
    };
  }

  let httpRequest: DeploymentHttpRequest | null = null;
  const hook = request.deployHookUrl?.trim();
  if (hook) {
    const url = checkHttpsUrl(hook);
    if (!url) {
      return { ok: false, requestIssued: false, error: 'Deploy Hook URL must be an https URL without credentials.' };
    }
    httpRequest = {
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        environment: request.environment,
        ...(request.ref?.trim() ? { ref: request.ref.trim() } : {}),
      }),
    };
  } else if (def.apiDeploy?.kind === 'netlify-site-build') {
    const token = request.token?.trim();
    const siteId = request.siteId?.trim();
    if (!token || !siteId) {
      return {
        ok: false,
        requestIssued: false,
        error: 'Netlify site builds need a token and Site ID, or a Build Hook URL.',
      };
    }
    httpRequest = {
      method: 'POST',
      url: `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/builds`,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    };
  } else {
    const hint = def.supportsDeployHook
      ? 'Paste a provider Deploy Hook URL to trigger a deploy.'
      : `${def.name} has no direct deploy API configured here; use its dashboard or CLI.`;
    return { ok: false, requestIssued: false, error: hint };
  }

  try {
    const response = await http(httpRequest);
    return {
      ok: response.ok,
      requestIssued: true,
      request: { method: httpRequest.method, url: httpRequest.url },
      status: response.status,
      body: response.body.slice(0, 2000),
      ...(response.ok ? {} : { error: `Provider returned HTTP ${response.status}.` }),
    };
  } catch (err) {
    return {
      ok: false,
      requestIssued: true,
      request: { method: httpRequest.method, url: httpRequest.url },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
