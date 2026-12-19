import { describe, expect, it, vi } from 'vitest';
import {
  buildDeploymentPlan,
  detectDeploymentProviders,
  detectPackageManager,
  executeDeployment,
  parsePackageManifest,
  verifyDeploymentToken,
  type DeploymentHttp,
} from './deployment';

function httpStub(overrides: Partial<Awaited<ReturnType<DeploymentHttp>>> = {}) {
  return vi.fn(async () => ({
    status: 200,
    ok: true,
    body: '{}',
    ...overrides,
  }));
}

describe('deployment detection and plan', () => {
  it('detects provider manifests and hides generic package.json noise', () => {
    const detections = detectDeploymentProviders(['vercel.json', 'package.json', 'src/app.ts']);
    expect(detections.map((item) => item.provider.id)).toEqual(['vercel']);
    expect(detections[0].manifests).toEqual(['vercel.json']);
  });

  it('falls back to a static project when no provider config exists', () => {
    const detections = detectDeploymentProviders(['package.json', 'README.md']);
    expect(detections.map((item) => item.provider.id)).toEqual(['static']);
  });

  it('detects the package manager from lockfiles', () => {
    expect(detectPackageManager(['pnpm-lock.yaml', 'package.json'])).toBe('pnpm');
    expect(detectPackageManager(['yarn.lock', 'package.json'])).toBe('yarn');
    expect(detectPackageManager(['bun.lockb', 'package.json'])).toBe('bun');
    expect(detectPackageManager(['package-lock.json', 'package.json'])).toBe('npm');
    expect(detectPackageManager(['README.md'])).toBe('unknown');
  });

  it('builds a local plan with build/test/deploy commands', () => {
    const plan = buildDeploymentPlan({
      paths: ['vercel.json', 'pnpm-lock.yaml', 'package.json'],
      packageJsonRaw: JSON.stringify({
        name: 'demo',
        scripts: { build: 'vite build', test: 'vitest', deploy: 'vercel deploy' },
      }),
    });
    expect(plan.packageName).toBe('demo');
    expect(plan.packageManager).toBe('pnpm');
    expect(plan.buildCommand).toBe('pnpm run build');
    expect(plan.testCommand).toBe('pnpm run test');
    expect(plan.deployScript).toBe('pnpm run deploy');
    expect(plan.summary).toContain('Detected providers: Vercel');
    expect(plan.warnings).toEqual([]);
  });

  it('warns when no manifest or build script exists', () => {
    const plan = buildDeploymentPlan({ paths: ['README.md'] });
    expect(plan.detected).toEqual([]);
    expect(plan.warnings).toContain('No deployment manifest found at the project root.');
    expect(parsePackageManifest('nope')).toBeNull();
  });
});

describe('deployment execution', () => {
  it('never issues a production request without explicit confirmation', async () => {
    const http = httpStub();
    const result = await executeDeployment(
      {
        provider: 'vercel',
        environment: 'production',
        confirmedProduction: false,
        deployHookUrl: 'https://api.vercel.com/deploy-hook',
      },
      http,
    );
    expect(result.requestIssued).toBe(false);
    expect(result.error).toContain('explicit confirmation');
    expect(http).not.toHaveBeenCalled();
  });

  it('issues a deploy hook request for preview', async () => {
    const http = httpStub({ status: 202, body: 'queued' });
    const result = await executeDeployment(
      {
        provider: 'vercel',
        environment: 'preview',
        confirmedProduction: false,
        deployHookUrl: 'https://api.vercel.com/deploy-hook?token=x',
        ref: 'main',
      },
      http,
    );
    expect(result.ok).toBe(true);
    expect(result.requestIssued).toBe(true);
    expect(result.status).toBe(202);
    expect(http).toHaveBeenCalledWith({
      method: 'POST',
      url: 'https://api.vercel.com/deploy-hook?token=x',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environment: 'preview', ref: 'main' }),
    });
  });

  it('rejects non-https hooks and unsupported providers', async () => {
    const http = httpStub();
    const insecure = await executeDeployment(
      {
        provider: 'vercel',
        environment: 'preview',
        confirmedProduction: false,
        deployHookUrl: 'http://example.com/hook',
      },
      http,
    );
    expect(insecure.requestIssued).toBe(false);
    expect(insecure.error).toContain('https');
    const firebase = await executeDeployment(
      { provider: 'firebase', environment: 'preview', confirmedProduction: false },
      http,
    );
    expect(firebase.requestIssued).toBe(false);
    expect(firebase.error).toContain('dashboard or CLI');
    expect(http).not.toHaveBeenCalled();
  });

  it('requires a token and site id for a Netlify site build', async () => {
    const http = httpStub();
    const missing = await executeDeployment(
      { provider: 'netlify', environment: 'preview', confirmedProduction: false, token: 't' },
      http,
    );
    expect(missing.requestIssued).toBe(false);
    const result = await executeDeployment(
      {
        provider: 'netlify',
        environment: 'production',
        confirmedProduction: true,
        token: 'secret',
        siteId: 'site 1',
      },
      http,
    );
    expect(result.requestIssued).toBe(true);
    expect(http).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: 'https://api.netlify.com/api/v1/sites/site%201/builds',
        headers: expect.objectContaining({ Authorization: 'Bearer secret' }),
      }),
    );
  });
});

describe('token verification', () => {
  it('does nothing without a token', async () => {
    const http = httpStub();
    const result = await verifyDeploymentToken('vercel', '  ', http);
    expect(result.ok).toBe(false);
    expect(result.supported).toBe(true);
    expect(http).not.toHaveBeenCalled();
  });

  it('reports unsupported providers and provider errors', async () => {
    const unsupported = await verifyDeploymentToken('render', 'token', httpStub());
    expect(unsupported.supported).toBe(false);
    const http = httpStub({ status: 401, ok: false, body: '{"message":"bad token"}' });
    const result = await verifyDeploymentToken('vercel', 'token', http);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('bad token');
    expect(http).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.vercel.com/v2/user',
        headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      }),
    );
  });
});
