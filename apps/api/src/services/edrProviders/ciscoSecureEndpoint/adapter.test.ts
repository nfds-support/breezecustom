import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EdrProviderRequestError, type EdrAdapterContext, type GuardedFetch } from '../types';
import { ciscoSecureEndpointAdapter as adapter } from './adapter';
import { CISCO_HOST_ALLOWLIST } from './client';

const fx = (n: string) => readFileSync(join(__dirname, '__fixtures__', n), 'utf8');
const CLIENT_ID = 'client-id-01';
const CLIENT_SECRET = 'client-secret-value';
const ORG = 'orgparent0001';
const CHILD_A = 'orgchilda0001';
const CHILD_B = 'orgchildb0001';
const DEVICE = '20a0ce9f-44d1-4cbb-ab04-8a0705448b72';

type Reply = { status?: number; body: string };
type Route = Reply | ((url: URL, init: { method: string; headers: Record<string, string> }) => Reply);

function json(v: unknown, status = 200): Reply {
  return { status, body: typeof v === 'string' ? v : JSON.stringify(v) };
}

function makeCtx(routes: Record<string, Route>, over: Partial<EdrAdapterContext> = {}) {
  const calls: Array<{ url: URL; method: string; headers: Record<string, string> }> = [];
  const fetch: GuardedFetch = vi.fn(async (rawUrl, init) => {
    const url = new URL(rawUrl);
    calls.push({ url, method: init.method, headers: init.headers });
    const key = `${init.method} ${url.hostname}${url.pathname}`;
    const route = routes[key] ?? routes[url.pathname];
    if (!route) throw new Error(`unrouted ${key}`);
    const r = typeof route === 'function' ? route(url, init) : route;
    return { status: r.status ?? 200, headers: new Headers(), text: async () => r.body };
  });
  const ctx: EdrAdapterContext = {
    creds: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, region: 'us' },
    baseUrl: null,
    region: null,
    fetch,
    limiter: { acquire: vi.fn(async () => undefined) },
    runCache: new Map(),
    ...over,
  };
  return { ctx, calls };
}

function oauthRoutes(extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    'POST visibility.amp.cisco.com/iroh/oauth2/token': json({ access_token: 'vis-token-aaaa', expires_in: 600 }),
    'POST api.amp.cisco.com/v3/access_tokens': json({ access_token: 'se-token-bbbbbbbb' }),
    'GET api.amp.cisco.com/v3/organizations': json(fx('organizations.json')),
    [`GET api.amp.cisco.com/v3/organizations/${ORG}/mssp/customers`]: json(fx('mssp-customers.json')),
    [`GET api.amp.cisco.com/v3/organizations/${CHILD_A}/mssp/customers`]: { status: 404, body: '{}' },
    [`GET api.amp.cisco.com/v3/organizations/${CHILD_B}/mssp/customers`]: { status: 404, body: '{}' },
    [`GET api.amp.cisco.com/v3/organizations/${CHILD_A}/devices`]: json(fx('devices-a.json')),
    [`GET api.amp.cisco.com/v3/organizations/${CHILD_B}/devices`]: json({ meta: { start: 0, size: 100, total: 0 }, data: [] }),
    'GET api.amp.cisco.com/v1/events': json(fx('events.json')),
    'GET api.amp.cisco.com/v1/mssp/customers': { status: 404, body: '{}' },
    ...extra,
  };
}

async function rejection(p: Promise<unknown>): Promise<EdrProviderRequestError> {
  try { await p; } catch (e) { return e as EdrProviderRequestError; }
  throw new Error('expected rejection');
}

describe('cisco secure endpoint adapter declaration', () => {
  it('is a live partner adapter with no response actions', () => {
    expect(adapter.hostAllowlist).toEqual([...CISCO_HOST_ALLOWLIST]);
    expect(adapter.hostAllowlist).toContain('visibility.amp.cisco.com');
    expect(adapter.baseUrlPolicy).toBeNull();
    expect(adapter.capabilities).toMatchObject({
      tenantModel: 'partner',
      detectionDelivery: 'poll',
      detectionStatusModel: 'delta_with_updates',
      actions: [],
      installer: 'none',
    });
    expect(adapter.performAction).toBeUndefined();
  });

  it('rejects malformed credentials without echoing the secret', async () => {
    const { ctx } = makeCtx({}, { creds: { clientId: 'short', clientSecret: 'tiny-secret-value', region: 'us', extra: 1 } });
    const err = await rejection(adapter.listTenants(ctx, { id: 'x', type: 'mssp' }));
    expect(err).toMatchObject({ code: 'config', scope: 'connection' });
    expect(err.message).not.toContain('tiny-secret-value');
  });
});

describe('testConnection', () => {
  it('saves an MSSP console after the two-step token exchange', async () => {
    const { ctx, calls } = makeCtx(oauthRoutes());
    await expect(adapter.testConnection(ctx)).resolves.toMatchObject({
      ok: true,
      rootId: ORG,
      rootName: 'NFDS MSSP',
      rootType: 'mssp',
      tenantCount: 2,
    });
    expect(calls.some((c) => c.url.pathname === '/iroh/oauth2/token')).toBe(true);
    expect(calls.some((c) => c.url.pathname === '/v3/access_tokens')).toBe(true);
    expect(JSON.stringify(calls.map((c) => c.headers))).not.toContain(CLIENT_SECRET);
  });

  it('falls back to AMP console Basic auth when the visibility token is rejected', async () => {
    const { ctx } = makeCtx({
      'POST visibility.amp.cisco.com/iroh/oauth2/token': { status: 401, body: '{}' },
      'GET api.amp.cisco.com/v1/version': json({ version: 'v1.2.0', data: {} }),
      'GET api.amp.cisco.com/v3/organizations': { status: 401, body: '{}' },
      'GET api.amp.cisco.com/v1/mssp/customers': json({
        data: [{ customer_guid: 'cust-a', name: 'Customer A', organizationIdentifier: CHILD_A }],
      }),
    });
    await expect(adapter.testConnection(ctx)).resolves.toMatchObject({
      ok: true,
      tenantCount: 1,
      capabilityNotes: expect.arrayContaining(['auth: AMP console client id and API key']),
    });
  });

  it('refuses a dead credential without calling inventory after auth fails', async () => {
    const { ctx, calls } = makeCtx({
      'POST visibility.amp.cisco.com/iroh/oauth2/token': { status: 401, body: '{}' },
      'GET api.amp.cisco.com/v1/version': { status: 401, body: '{}' },
    });
    await expect(adapter.testConnection(ctx)).resolves.toMatchObject({ ok: false, reauth: true });
    expect(calls.some((c) => c.url.pathname.includes('/devices'))).toBe(false);
  });
});

describe('sync', () => {
  it('lists child organizations as tenants and maps a device', async () => {
    const { ctx } = makeCtx(oauthRoutes());
    const tenants = await adapter.listTenants(ctx, { id: ORG, type: 'mssp' });
    expect(tenants.map((t) => t.vendorTenantId).sort()).toEqual([CHILD_A, CHILD_B]);
    const endpoints = await adapter.listEndpoints(ctx, { vendorTenantId: CHILD_A, apiHost: null });
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]).toMatchObject({
      vendorEndpointId: DEVICE,
      hostname: 'host-a',
      fqdn: 'host-a.example.test',
      osPlatform: 'windows',
      isolationState: 'not_isolated',
      macAddresses: ['3f:1e:b2:28:25:24'],
    });
  });

  it('groups a detection with its quarantine event and drops another connector', async () => {
    const { ctx } = makeCtx(oauthRoutes());
    const page = await adapter.listDetections(ctx, { vendorTenantId: CHILD_A, apiHost: null }, null, new Date('2026-12-14T12:00:00Z'));
    expect(page.detections).toHaveLength(1);
    expect(page.detections[0]).toMatchObject({
      vendorDetectionId: 'det-1',
      vendorKind: 'detection',
      vendorEndpointId: DEVICE,
      status: 'mitigated',
      severity: 'medium',
      threatName: 'W32.Example',
    });
    expect(page.cursor).toContain('windowEnd');
  });

  it('does not list another customer\'s computers when a child org device call fails', async () => {
    const { ctx } = makeCtx(oauthRoutes({
      [`GET api.amp.cisco.com/v3/organizations/${CHILD_A}/devices`]: { status: 404, body: '{}' },
      'GET api.amp.cisco.com/v1/computers': json({ data: [{ connector_guid: DEVICE, hostname: 'leaked' }] }),
    }));
    const err = await rejection(adapter.listEndpoints(ctx, { vendorTenantId: CHILD_A, apiHost: null }));
    expect(err).toMatchObject({ code: 'not_found', scope: 'tenant' });
  });
});
