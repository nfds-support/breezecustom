import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createSolutionsRoutes, type SolutionsRouteEnv } from './routes';

describe('solutions staff routes', () => {
  it('refuses a list without an organization', async () => {
    const app = createSolutionsRoutes({ execute: vi.fn() });
    const res = await app.request('/solutions');
    expect(res.status).toBe(400);
  });

  it('lists solutions for an accessible organization', async () => {
    const execute = vi.fn(async () => [{ id: '11111111-1111-4111-8111-111111111111', name: 'Portal' }]);
    const routes = createSolutionsRoutes({ execute });
    const app = new Hono<SolutionsRouteEnv>();
    app.use('*', async (c, next) => {
      c.set('auth', { accessibleOrgIds: ['22222222-2222-4222-8222-222222222222'], canAccessOrg: () => true });
      await next();
    });
    app.route('/', routes);
    const res = await app.request('/solutions?orgId=22222222-2222-4222-8222-222222222222');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Portal' }] });
  });
});
