import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createHuduRoutes } from './huduRoutes';
import type { SolutionsRouteEnv } from './routes';

function appWith(
  auth: SolutionsRouteEnv['Variables']['auth'] & Record<string, unknown>,
  execute: (query: unknown) => Promise<unknown> = async () => [],
) {
  const routes = createHuduRoutes({ execute }, { encryptForColumn: (_t, _c, value) => `sealed:${value}` });
  const app = new Hono<SolutionsRouteEnv>();
  app.use('*', async (c, next) => {
    c.set('auth', auth);
    await next();
  });
  app.route('/', routes);
  return { app, execute };
}

describe('Hudu staff routes', () => {
  it('refuses a partner connection read without full partner access', async () => {
    const { app } = appWith({ scope: 'partner', partnerId: '11111111-1111-4111-8111-111111111111', partnerOrgAccess: 'selected' });
    const res = await app.request('/hudu/connection');
    expect(res.status).toBe(403);
  });

  it('stores a sealed key and does not echo it', async () => {
    const execute = vi.fn(async () => [{ baseUrl: 'https://example.huducloud.com', status: 'connected', hasKey: true }]) as (query: unknown) => Promise<unknown>;
    const { app } = appWith({
      scope: 'partner',
      partnerId: '11111111-1111-4111-8111-111111111111',
      partnerOrgAccess: 'all',
    }, execute);
    const res = await app.request('/hudu/connection', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'https://example.huducloud.com', apiKey: 'secret-key' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { hasKey: boolean } };
    expect(body.data.hasKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain('secret-key');
  });

  it('rejects portal visibility for a draft article', async () => {
    const execute = vi.fn(async () => [{ draft: true, archivedAt: null }]) as (query: unknown) => Promise<unknown>;
    const { app } = appWith({
      accessibleOrgIds: ['22222222-2222-4222-8222-222222222222'],
      canAccessOrg: () => true,
    }, execute);
    const res = await app.request('/hudu/articles/33333333-3333-4333-8333-333333333333?orgId=22222222-2222-4222-8222-222222222222', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ portalVisible: true }),
    });
    expect(res.status).toBe(409);
  });
});
