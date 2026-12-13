import { Hono } from 'hono';
import { getPortalRoadmap } from '../../services/orgRoadmapService';

export const portalRoadmapRoutes = new Hono();

/** Published cards and published reviews for the caller's organization. */
portalRoadmapRoutes.get('/roadmap', async (c) => {
  const auth = c.get('portalAuth');
  return c.json({ data: await getPortalRoadmap(auth.user.orgId) });
});
