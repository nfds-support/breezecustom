import { Hono } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { backblazeBillingSettings, partners } from '../db/schema';
import { authMiddleware, requireMfa, requirePermission, requireScope, withAuthDbAccessContext, type AuthContext } from '../middleware/auth';
import { PERMISSIONS } from '../services/permissions';
import { canManagePartnerWidePolicies } from '../services/partnerWideAccess';

export const backblazeBillingRoutes = new Hono();

const priceSchema = z.object({
  pricePerGb: z.string().regex(/^\d+(\.\d{1,4})?$/, 'pricePerGb must be a non-negative amount with at most 4 decimals'),
});

backblazeBillingRoutes.get(
  '/partner/backblaze-billing',
  authMiddleware,
  requireScope('partner', 'system'),
  requirePermission(PERMISSIONS.INVOICES_READ.resource, PERMISSIONS.INVOICES_READ.action),
  async (c) => {
    const auth = c.get('auth') as AuthContext;
    if (!auth.partnerId) return c.json({ error: 'Partner context required' }, 400);
    const [row] = await withAuthDbAccessContext(auth, () => db.select().from(backblazeBillingSettings)
      .where(eq(backblazeBillingSettings.partnerId, auth.partnerId!)).limit(1));
    return c.json({ data: row ?? null });
  },
);

backblazeBillingRoutes.put(
  '/partner/backblaze-billing',
  authMiddleware,
  requireScope('partner', 'system'),
  requirePermission(PERMISSIONS.INVOICES_WRITE.resource, PERMISSIONS.INVOICES_WRITE.action),
  requireMfa(),
  async (c) => {
    const auth = c.get('auth') as AuthContext;
    if (!auth.partnerId) return c.json({ error: 'Partner context required' }, 400);
    if (!canManagePartnerWidePolicies(auth)) return c.json({ error: 'Partner-wide billing access required' }, 403);
    const parsed = priceSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid price' }, 400);
    const partnerId = auth.partnerId;
    const row = await withAuthDbAccessContext(auth, async () => {
      const [partner] = await db.select({ currencyCode: partners.currencyCode }).from(partners)
        .where(eq(partners.id, partnerId)).limit(1);
      if (!partner) return null;
      const [saved] = await db.insert(backblazeBillingSettings).values({
        partnerId,
        pricePerGb: parsed.data.pricePerGb,
        currencyCode: partner.currencyCode,
        updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: backblazeBillingSettings.partnerId,
        set: { pricePerGb: parsed.data.pricePerGb, currencyCode: partner.currencyCode, updatedAt: new Date() },
      }).returning();
      return saved ?? null;
    });
    if (!row) return c.json({ error: 'Partner not found' }, 404);
    return c.json({ data: row });
  },
);
