/**
 * Organization roadmap routes, mounted at `/orgs`:
 *
 *   GET    /orgs/:orgId/roadmap
 *   GET    /orgs/:orgId/roadmap/link-options
 *   POST   /orgs/:orgId/roadmap/cards
 *   PATCH  /orgs/:orgId/roadmap/cards/:id
 *   POST   /orgs/:orgId/roadmap/cards/:id/implement
 *   DELETE /orgs/:orgId/roadmap/cards/:id
 *   POST   /orgs/:orgId/roadmap/reviews
 *   PATCH  /orgs/:orgId/roadmap/reviews/:id
 *   POST   /orgs/:orgId/roadmap/reviews/:id/publish
 *
 * Reads require organizations:read. Mutations require organizations:write.
 * Implementing a card never accepts a quote.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '../lib/validation';
import { authMiddleware, requireScope, requirePermission } from '../middleware/auth';
import { PERMISSIONS } from '../services/permissions';
import {
  createRoadmapCardSchema,
  createRoadmapReviewSchema,
  updateRoadmapCardSchema,
  updateRoadmapReviewSchema,
} from '@breeze/shared';
import {
  createRoadmapCard,
  createRoadmapReview,
  deleteRoadmapCard,
  getRoadmapBoard,
  implementRoadmapCard,
  listRoadmapLinkOptions,
  publishRoadmapReview,
  updateRoadmapCard,
  updateRoadmapReview,
} from '../services/orgRoadmapService';
import { deliverableActorFrom, handleDeliverableError } from './serviceDeliverables';

export const orgRoadmapRoutes = new Hono();
orgRoadmapRoutes.use('*', authMiddleware);

const scopes = requireScope('partner', 'system');
const readPerm = requirePermission(PERMISSIONS.ORGS_READ.resource, PERMISSIONS.ORGS_READ.action);
const writePerm = requirePermission(PERMISSIONS.ORGS_WRITE.resource, PERMISSIONS.ORGS_WRITE.action);

const orgParam = z.object({ orgId: z.string().guid() });
const idParam = orgParam.extend({ id: z.string().guid() });

orgRoadmapRoutes.get('/:orgId/roadmap', scopes, readPerm, zValidator('param', orgParam), async (c) => {
  try {
    return c.json({ data: await getRoadmapBoard(c.req.valid('param').orgId, deliverableActorFrom(c)) });
  } catch (err) { return handleDeliverableError(c, err); }
});

orgRoadmapRoutes.get('/:orgId/roadmap/link-options', scopes, readPerm, zValidator('param', orgParam), async (c) => {
  try {
    return c.json({ data: await listRoadmapLinkOptions(c.req.valid('param').orgId, deliverableActorFrom(c)) });
  } catch (err) { return handleDeliverableError(c, err); }
});

orgRoadmapRoutes.post(
  '/:orgId/roadmap/cards',
  scopes, writePerm,
  zValidator('param', orgParam), zValidator('json', createRoadmapCardSchema),
  async (c) => {
    try {
      return c.json({ data: await createRoadmapCard(c.req.valid('param').orgId, c.req.valid('json'), deliverableActorFrom(c)) }, 201);
    } catch (err) { return handleDeliverableError(c, err); }
  },
);

orgRoadmapRoutes.patch(
  '/:orgId/roadmap/cards/:id',
  scopes, writePerm,
  zValidator('param', idParam), zValidator('json', updateRoadmapCardSchema),
  async (c) => {
    const { orgId, id } = c.req.valid('param');
    try {
      return c.json({ data: await updateRoadmapCard(orgId, id, c.req.valid('json'), deliverableActorFrom(c)) });
    } catch (err) { return handleDeliverableError(c, err); }
  },
);

orgRoadmapRoutes.post(
  '/:orgId/roadmap/cards/:id/implement',
  scopes, writePerm,
  zValidator('param', idParam),
  async (c) => {
    const { orgId, id } = c.req.valid('param');
    try {
      return c.json({ data: await implementRoadmapCard(orgId, id, deliverableActorFrom(c)) });
    } catch (err) { return handleDeliverableError(c, err); }
  },
);

orgRoadmapRoutes.delete('/:orgId/roadmap/cards/:id', scopes, writePerm, zValidator('param', idParam), async (c) => {
  const { orgId, id } = c.req.valid('param');
  try {
    await deleteRoadmapCard(orgId, id, deliverableActorFrom(c));
    return c.json({ data: { ok: true } });
  } catch (err) { return handleDeliverableError(c, err); }
});

orgRoadmapRoutes.post(
  '/:orgId/roadmap/reviews',
  scopes, writePerm,
  zValidator('param', orgParam), zValidator('json', createRoadmapReviewSchema),
  async (c) => {
    try {
      return c.json({ data: await createRoadmapReview(c.req.valid('param').orgId, c.req.valid('json'), deliverableActorFrom(c)) }, 201);
    } catch (err) { return handleDeliverableError(c, err); }
  },
);

orgRoadmapRoutes.patch(
  '/:orgId/roadmap/reviews/:id',
  scopes, writePerm,
  zValidator('param', idParam), zValidator('json', updateRoadmapReviewSchema),
  async (c) => {
    const { orgId, id } = c.req.valid('param');
    try {
      return c.json({ data: await updateRoadmapReview(orgId, id, c.req.valid('json'), deliverableActorFrom(c)) });
    } catch (err) { return handleDeliverableError(c, err); }
  },
);

orgRoadmapRoutes.post(
  '/:orgId/roadmap/reviews/:id/publish',
  scopes, writePerm,
  zValidator('param', idParam),
  async (c) => {
    const { orgId, id } = c.req.valid('param');
    try {
      return c.json({ data: await publishRoadmapReview(orgId, id, deliverableActorFrom(c)) });
    } catch (err) { return handleDeliverableError(c, err); }
  },
);
