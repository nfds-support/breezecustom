import { Hono, type Context, type Next } from 'hono';
import { zValidator } from '../lib/validation';
import { z } from 'zod';
import { authMiddleware, withAuthDbAccessContext, requireMfa, requirePermission, requireScope, type AuthContext } from '../middleware/auth';
import { PERMISSIONS } from '../services/permissions';
import {
  canManagePartnerWidePolicies,
  PARTNER_WIDE_WRITE_DENIED_MESSAGE,
} from '../services/partnerWideAccess';
import { enqueueVoipmsSync } from '../jobs/voipmsSyncWorker';
import {
  loadVoipmsOverview,
  mapVoipmsSubaccount,
  saveVoipmsIntegration,
  VoipmsMapRefusedError,
} from '../services/voipmsSyncService';
import { captureException } from '../services/sentry';

export const voipmsRoutes = new Hono();

const readPerm = requirePermission(PERMISSIONS.BILLING_MANAGE.resource, PERMISSIONS.BILLING_MANAGE.action);
const writePerm = readPerm;
const partnerScopes = requireScope('partner', 'system');

function partnerIdOf(auth: AuthContext, requested?: string): { partnerId: string } | { error: string; status: 400 | 403 } {
  if (auth.scope === 'partner') {
    if (!auth.partnerId) return { error: 'Partner context required', status: 403 };
    if (requested && requested !== auth.partnerId) return { error: 'Access to this partner denied', status: 403 };
    return { partnerId: auth.partnerId };
  }
  if (auth.scope === 'organization') return { error: 'VoIP.ms is managed at partner scope', status: 403 };
  if (!requested) return { error: 'partnerId is required for system scope', status: 400 };
  return { partnerId: requested };
}

voipmsRoutes.use('*', authMiddleware);
voipmsRoutes.use('*', async (c: Context, next: Next) => {
  const auth = c.get('auth') as AuthContext;
  if (!canManagePartnerWidePolicies(auth)) {
    const error = auth.scope === 'organization'
      ? 'VoIP.ms is managed at partner scope'
      : PARTNER_WIDE_WRITE_DENIED_MESSAGE;
    return c.json({ error }, 403);
  }
  return next();
});

voipmsRoutes.get('/', partnerScopes, readPerm, zValidator('query', z.object({
  partnerId: z.string().guid().optional(),
})), async (c) => {
  const auth = c.get('auth') as AuthContext;
  const partner = partnerIdOf(auth, c.req.valid('query').partnerId);
  if ('error' in partner) return c.json({ error: partner.error }, partner.status);
  return c.json({ data: await withAuthDbAccessContext(auth, () => loadVoipmsOverview(partner.partnerId)) });
});

voipmsRoutes.post('/integration', partnerScopes, writePerm, requireMfa(), zValidator('json', z.object({
  partnerId: z.string().guid().optional(),
  apiUsername: z.string().min(1).max(320).optional(),
  apiPassword: z.string().min(1).max(500).optional(),
})), async (c) => {
  const auth = c.get('auth') as AuthContext;
  const body = c.req.valid('json');
  const partner = partnerIdOf(auth, body.partnerId);
  if ('error' in partner) return c.json({ error: partner.error }, partner.status);
  try {
    const id = await withAuthDbAccessContext(auth, () => saveVoipmsIntegration({
      partnerId: partner.partnerId,
      apiUsername: body.apiUsername,
      apiPassword: body.apiPassword,
      userId: auth.user.id,
    }));
    let jobId: string | null = null;
    try {
      jobId = await enqueueVoipmsSync(id);
    } catch (err) {
      captureException(err instanceof Error ? err : new Error(String(err)));
    }
    return c.json({ data: { id, jobId } });
  } catch (err) {
    if (err instanceof VoipmsMapRefusedError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

voipmsRoutes.post('/sync', partnerScopes, writePerm, requireMfa(), zValidator('json', z.object({
  partnerId: z.string().guid().optional(),
})), async (c) => {
  const auth = c.get('auth') as AuthContext;
  const partner = partnerIdOf(auth, c.req.valid('json').partnerId);
  if ('error' in partner) return c.json({ error: partner.error }, partner.status);
  const overview = await withAuthDbAccessContext(auth, () => loadVoipmsOverview(partner.partnerId));
  if (!overview.integration) return c.json({ error: 'VoIP.ms is not connected' }, 404);
  const jobId = await enqueueVoipmsSync(overview.integration.id);
  return c.json({ data: { jobId } });
});

voipmsRoutes.post('/subaccounts/map', partnerScopes, writePerm, zValidator('json', z.object({
  partnerId: z.string().guid().optional(),
  account: z.string().min(1).max(80),
  orgId: z.string().guid().nullable(),
  ignored: z.boolean().optional(),
})), async (c) => {
  const auth = c.get('auth') as AuthContext;
  const body = c.req.valid('json');
  const partner = partnerIdOf(auth, body.partnerId);
  if ('error' in partner) return c.json({ error: partner.error }, partner.status);
  if (!body.ignored && !body.orgId) return c.json({ error: 'Choose an organization or ignore the sub-account' }, 400);
  try {
    await withAuthDbAccessContext(auth, () => mapVoipmsSubaccount({
      partnerId: partner.partnerId,
      account: body.account,
      orgId: body.orgId,
      ignored: body.ignored === true,
      userId: auth.user.id,
    }));
    return c.json({ data: { ok: true } });
  } catch (err) {
    if (err instanceof VoipmsMapRefusedError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});
