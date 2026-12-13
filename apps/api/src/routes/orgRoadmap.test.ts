import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../middleware/auth', () => ({
  authMiddleware: async (c: any, next: any) => {
    if (!c.req.header('authorization')) return c.json({ error: 'Unauthorized' }, 401);
    c.set('auth', { user: { id: 'u1' }, partnerId: 'p1', accessibleOrgIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], scope: 'partner' });
    return next();
  },
  requireScope: () => async (_c: any, next: any) => next(),
  requirePermission: () => async (c: any, next: any) =>
    c.req.header('x-allow') === 'true' ? next() : c.json({ error: 'Forbidden' }, 403),
}));

const service = vi.hoisted(() => ({
  getRoadmapBoard: vi.fn(),
  listRoadmapLinkOptions: vi.fn(),
  createRoadmapCard: vi.fn(),
  updateRoadmapCard: vi.fn(),
  implementRoadmapCard: vi.fn(),
  deleteRoadmapCard: vi.fn(),
  createRoadmapReview: vi.fn(),
  updateRoadmapReview: vi.fn(),
  publishRoadmapReview: vi.fn(),
}));
vi.mock('../services/orgRoadmapService', () => service);
vi.mock('../services/serviceDeliverableService', () => ({
  listDeliverables: vi.fn(), getDeliverable: vi.fn(), createDeliverable: vi.fn(), updateDeliverable: vi.fn(), deactivateDeliverable: vi.fn(), listOccurrences: vi.fn(), deliverOccurrence: vi.fn(), waiveOccurrence: vi.fn(), reopenOccurrence: vi.fn(), rescheduleOccurrence: vi.fn(), addEvidence: vi.fn(), removeEvidence: vi.fn(),
  DeliverableServiceError: class DeliverableServiceError extends Error {
    constructor(msg: string, public status = 400, public code = 'ERR') { super(msg); }
  },
}));

import { authMiddleware } from '../middleware/auth';
import { orgRoadmapRoutes } from './orgRoadmap';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CARD = '11111111-1111-4111-8111-111111111111';
const AUTH = { authorization: 'Bearer token', 'x-allow': 'true' };
const app = new Hono();
app.use('*', authMiddleware);
app.route('/', orgRoadmapRoutes);

describe('org roadmap routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.getRoadmapBoard.mockResolvedValue({ columns: [], cards: [], reviews: [] });
    service.implementRoadmapCard.mockResolvedValue({ id: CARD, column: 'implemented' });
    service.publishRoadmapReview.mockResolvedValue({ id: CARD, status: 'published' });
    service.createRoadmapCard.mockResolvedValue({ id: CARD });
  });

  it('401 without a session', async () => {
    expect((await app.request(`/${ORG}/roadmap`)).status).toBe(401);
  });

  it('403 without permission', async () => {
    expect((await app.request(`/${ORG}/roadmap`, { headers: { authorization: 'Bearer token' } })).status).toBe(403);
  });

  it('GET returns the staff board', async () => {
    const res = await app.request(`/${ORG}/roadmap`, { headers: AUTH });
    expect(res.status).toBe(200);
    expect(service.getRoadmapBoard).toHaveBeenCalled();
  });

  it('implement is a staff write and does not accept a quote', async () => {
    const res = await app.request(`/${ORG}/roadmap/cards/${CARD}/implement`, { method: 'POST', headers: AUTH });
    expect(res.status).toBe(200);
    expect(service.implementRoadmapCard).toHaveBeenCalledWith(ORG, CARD, expect.anything());
    expect(service.publishRoadmapReview).not.toHaveBeenCalled();
  });

  it('publish freezes a quarterly review', async () => {
    const res = await app.request(`/${ORG}/roadmap/reviews/${CARD}/publish`, { method: 'POST', headers: AUTH });
    expect(res.status).toBe(200);
    expect(service.publishRoadmapReview).toHaveBeenCalled();
  });
});
