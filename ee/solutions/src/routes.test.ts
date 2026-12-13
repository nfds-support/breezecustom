import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createSolutionsRoutes, type SolutionsRouteEnv } from './routes';

const ORG_ID = '22222222-2222-4222-8222-222222222222';

function appWith(execute: (query: unknown) => Promise<unknown>) {
  const routes = createSolutionsRoutes({ execute });
  const app = new Hono<SolutionsRouteEnv>();
  app.use('*', async (c, next) => {
    c.set('auth', { accessibleOrgIds: [ORG_ID], canAccessOrg: () => true });
    await next();
  });
  app.route('/', routes);
  return app;
}

describe('solutions staff routes', () => {
  it('refuses a list without an organization', async () => {
    const app = createSolutionsRoutes({ execute: vi.fn() });
    const res = await app.request('/solutions');
    expect(res.status).toBe(400);
  });

  it('lists solutions for an accessible organization', async () => {
    const execute = vi.fn(async () => [{ id: '11111111-1111-4111-8111-111111111111', name: 'Portal' }]);
    const res = await appWith(execute).request(`/solutions?orgId=${ORG_ID}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Portal' }] });
  });

  it('creates a solution from the name when slug is blank', async () => {
    const execute = vi.fn(async () => {
      const call = execute.mock.calls.length;
      if (call === 1) return [{ partnerId: '33333333-3333-4333-8333-333333333333' }];
      if (call === 2) return [];
      return [{ id: '11111111-1111-4111-8111-111111111111', name: 'Client Portal', slug: 'client-portal', status: 'active' }];
    });
    const res = await appWith(execute).request(`/solutions?orgId=${ORG_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Client Portal', slug: '  ', hostingNote: '' }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      data: { id: '11111111-1111-4111-8111-111111111111', name: 'Client Portal', slug: 'client-portal', status: 'active' },
    });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('refuses a create with no name', async () => {
    const execute = vi.fn();
    const res = await appWith(execute).request(`/solutions?orgId=${ORG_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '  ', slug: '' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Name is required' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('returns 409 when the slug is already used in the organization', async () => {
    const execute = vi.fn(async () => {
      const call = execute.mock.calls.length;
      if (call === 1) return [{ partnerId: '33333333-3333-4333-8333-333333333333' }];
      return [{ id: '11111111-1111-4111-8111-111111111111' }];
    });
    const res = await appWith(execute).request(`/solutions?orgId=${ORG_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Client Portal', slug: 'client-portal' }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'A solution with that slug already exists' });
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
