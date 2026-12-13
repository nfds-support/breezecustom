import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { slugFromName } from './slug';

export type SolutionsDb = {
  execute: (query: unknown) => Promise<unknown>;
};

type Auth = {
  scope?: string;
  orgId?: string | null;
  accessibleOrgIds?: string[] | null;
  user?: { id?: string };
  canAccessOrg?: (orgId: string) => boolean;
};

export type SolutionsRouteEnv = {
  Variables: {
    auth: Auth;
  };
};

const uuid = z.string().uuid();

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  return [];
}

function orgAllowed(auth: Auth | undefined, orgId: string): boolean {
  if (!auth) return false;
  if (typeof auth.canAccessOrg === 'function') return auth.canAccessOrg(orgId);
  if (auth.accessibleOrgIds == null) return true;
  return auth.accessibleOrgIds.includes(orgId);
}

function requireOrg(c: Context<SolutionsRouteEnv>): string | null {
  const auth = c.get('auth');
  const orgId = c.req.query('orgId')?.trim();
  if (!orgId || !uuid.safeParse(orgId).success) return null;
  if (!orgAllowed(auth, orgId)) return null;
  return orgId;
}

export function createSolutionsRoutes(db: SolutionsDb) {
  const app = new Hono<SolutionsRouteEnv>();

  app.get('/solutions', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const result = await db.execute(sql`
      SELECT id, org_id AS "orgId", name, slug, summary, status, hosting_note AS "hostingNote",
             created_at AS "createdAt", updated_at AS "updatedAt"
        FROM solutions_solutions
       WHERE org_id = ${orgId}::uuid
       ORDER BY name
    `);
    return c.json({ data: rowsOf(result) });
  });

  app.post('/solutions', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { name?: string; slug?: string; summary?: string; hostingNote?: string } | null;
    const name = body?.name?.trim() ?? '';
    if (!name) return c.json({ error: 'Name is required' }, 400);
    const slug = body?.slug?.trim() || slugFromName(name);
    if (!slug) return c.json({ error: 'Slug is required' }, 400);
    const partner = rowsOf(await db.execute(sql`SELECT partner_id AS "partnerId" FROM organizations WHERE id = ${orgId}::uuid LIMIT 1`))[0];
    if (!partner) return c.json({ error: 'Organization not found' }, 404);
    const existing = rowsOf(await db.execute(sql`
      SELECT id FROM solutions_solutions
       WHERE org_id = ${orgId}::uuid AND slug = ${slug}
       LIMIT 1
    `))[0];
    if (existing) return c.json({ error: 'A solution with that slug already exists' }, 409);
    const inserted = rowsOf(await db.execute(sql`
      INSERT INTO solutions_solutions (org_id, partner_id, name, slug, summary, hosting_note)
      VALUES (${orgId}::uuid, ${String(partner.partnerId)}::uuid, ${name}, ${slug}, ${body?.summary ?? null}, ${body?.hostingNote ?? null})
      RETURNING id, name, slug, status
    `));
    return c.json({ data: inserted[0] }, 201);
  });

  app.get('/solutions/:id', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const id = c.req.param('id');
    const solution = rowsOf(await db.execute(sql`
      SELECT id, name, slug, summary, status, hosting_note AS "hostingNote"
        FROM solutions_solutions WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid LIMIT 1
    `))[0];
    if (!solution) return c.json({ error: 'Solution not found' }, 404);
    const devices = rowsOf(await db.execute(sql`
      SELECT d.id, d.hostname, d.display_name AS "displayName", d.status
        FROM solutions_devices sd
        JOIN devices d ON d.id = sd.device_id
       WHERE sd.solution_id = ${id}::uuid AND sd.org_id = ${orgId}::uuid
    `));
    const tickets = rowsOf(await db.execute(sql`
      SELECT t.id, t.subject, t.status
        FROM solutions_tickets st
        JOIN tickets t ON t.id = st.ticket_id
       WHERE st.solution_id = ${id}::uuid AND st.org_id = ${orgId}::uuid AND t.deleted_at IS NULL
    `));
    const managers = rowsOf(await db.execute(sql`
      SELECT m.id, m.contact_id AS "contactId", c.name, c.email
        FROM solutions_portal_managers m
        JOIN contacts c ON c.id = m.contact_id
       WHERE m.org_id = ${orgId}::uuid
    `));
    const watchers = rowsOf(await db.execute(sql`
      SELECT w.id, w.ticket_id AS "ticketId", w.contact_id AS "contactId", w.email
        FROM solutions_ticket_watchers w
        JOIN solutions_tickets st ON st.ticket_id = w.ticket_id
       WHERE st.solution_id = ${id}::uuid AND w.org_id = ${orgId}::uuid
    `));
    const contracts = rowsOf(await db.execute(sql`
      SELECT c.id, c.name, c.status, c.interval_months AS "intervalMonths"
        FROM solutions_contracts sc
        JOIN contracts c ON c.id = sc.contract_id
       WHERE sc.solution_id = ${id}::uuid AND sc.org_id = ${orgId}::uuid
    `));
    const invoices = rowsOf(await db.execute(sql`
      SELECT i.id, i.invoice_number AS "invoiceNumber", i.status, i.total, i.currency_code AS "currencyCode"
        FROM solutions_invoices si
        JOIN invoices i ON i.id = si.invoice_id
       WHERE si.solution_id = ${id}::uuid AND si.org_id = ${orgId}::uuid
    `));
    const releases = rowsOf(await db.execute(sql`
      SELECT id, version, title, release_notes AS "releaseNotes", status, published_at AS "publishedAt"
        FROM solutions_releases WHERE solution_id = ${id}::uuid AND org_id = ${orgId}::uuid
       ORDER BY published_at DESC NULLS LAST
    `));
    const notices = rowsOf(await db.execute(sql`
      SELECT id, kind, title, body, status, window_start AS "windowStart", window_end AS "windowEnd"
        FROM solutions_notices WHERE solution_id = ${id}::uuid AND org_id = ${orgId}::uuid
       ORDER BY window_start DESC NULLS LAST
    `));
    const plans = rowsOf(await db.execute(sql`
      SELECT id, name, cadence, status, next_window_start AS "nextWindowStart", lead_days AS "leadDays"
        FROM solutions_maintenance_plans WHERE solution_id = ${id}::uuid AND org_id = ${orgId}::uuid
    `));
    return c.json({ data: { solution, devices, tickets, managers, watchers, contracts, invoices, releases, notices, plans } });
  });

  app.patch('/solutions/:id', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { status?: string; summary?: string; hostingNote?: string; name?: string } | null;
    if (!body) return c.json({ error: 'Invalid body' }, 400);
    if (body.status && body.status !== 'active' && body.status !== 'retired') return c.json({ error: 'Invalid status' }, 400);
    const updated = rowsOf(await db.execute(sql`
      UPDATE solutions_solutions
         SET name = COALESCE(${body.name ?? null}, name),
             summary = COALESCE(${body.summary ?? null}, summary),
             hosting_note = COALESCE(${body.hostingNote ?? null}, hosting_note),
             status = COALESCE(${body.status ?? null}, status),
             updated_at = now()
       WHERE id = ${c.req.param('id')}::uuid AND org_id = ${orgId}::uuid
       RETURNING id, status
    `));
    if (!updated[0]) return c.json({ error: 'Solution not found' }, 404);
    return c.json({ data: updated[0] });
  });

  app.post('/solutions/:id/devices', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { deviceId?: string } | null;
    if (!body?.deviceId || !uuid.safeParse(body.deviceId).success) return c.json({ error: 'deviceId is required' }, 400);
    await db.execute(sql`
      INSERT INTO solutions_devices (org_id, solution_id, device_id)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.deviceId}::uuid)
      ON CONFLICT (solution_id, device_id) DO NOTHING
    `);
    return c.json({ ok: true }, 201);
  });

  app.delete('/solutions/:id/devices/:deviceId', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    await db.execute(sql`
      DELETE FROM solutions_devices
       WHERE solution_id = ${c.req.param('id')}::uuid AND device_id = ${c.req.param('deviceId')}::uuid AND org_id = ${orgId}::uuid
    `);
    return c.json({ ok: true });
  });

  app.post('/solutions/:id/tickets', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { ticketId?: string } | null;
    if (!body?.ticketId || !uuid.safeParse(body.ticketId).success) return c.json({ error: 'ticketId is required' }, 400);
    await db.execute(sql`
      INSERT INTO solutions_tickets (org_id, solution_id, ticket_id)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.ticketId}::uuid)
      ON CONFLICT (solution_id, ticket_id) DO NOTHING
    `);
    return c.json({ ok: true }, 201);
  });

  app.post('/solutions/:id/contracts', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { contractId?: string } | null;
    if (!body?.contractId || !uuid.safeParse(body.contractId).success) return c.json({ error: 'contractId is required' }, 400);
    await db.execute(sql`
      INSERT INTO solutions_contracts (org_id, solution_id, contract_id)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.contractId}::uuid)
      ON CONFLICT (solution_id, contract_id) DO NOTHING
    `);
    return c.json({ ok: true }, 201);
  });

  app.post('/solutions/:id/invoices', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { invoiceId?: string } | null;
    if (!body?.invoiceId || !uuid.safeParse(body.invoiceId).success) return c.json({ error: 'invoiceId is required' }, 400);
    await db.execute(sql`
      INSERT INTO solutions_invoices (org_id, solution_id, invoice_id)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.invoiceId}::uuid)
      ON CONFLICT (solution_id, invoice_id) DO NOTHING
    `);
    return c.json({ ok: true }, 201);
  });

  app.post('/managers', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { contactId?: string } | null;
    if (!body?.contactId || !uuid.safeParse(body.contactId).success) return c.json({ error: 'contactId is required' }, 400);
    const auth = c.get('auth');
    await db.execute(sql`
      INSERT INTO solutions_portal_managers (org_id, contact_id, created_by)
      VALUES (${orgId}::uuid, ${body.contactId}::uuid, ${auth?.user?.id ?? null}::uuid)
      ON CONFLICT (org_id, contact_id) DO NOTHING
    `);
    return c.json({ ok: true }, 201);
  });

  app.delete('/managers/:contactId', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    await db.execute(sql`
      DELETE FROM solutions_portal_managers WHERE org_id = ${orgId}::uuid AND contact_id = ${c.req.param('contactId')}::uuid
    `);
    return c.json({ ok: true });
  });

  app.post('/watchers', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { ticketId?: string; contactId?: string; email?: string } | null;
    if (!body?.ticketId || !uuid.safeParse(body.ticketId).success) return c.json({ error: 'ticketId is required' }, 400);
    if (!body.contactId && !body.email?.trim()) return c.json({ error: 'Contact or email is required' }, 400);
    const auth = c.get('auth');
    await db.execute(sql`
      INSERT INTO solutions_ticket_watchers (org_id, ticket_id, contact_id, email, added_by)
      VALUES (${orgId}::uuid, ${body.ticketId}::uuid, ${body.contactId ?? null}::uuid, ${body.email?.trim() || null}, ${auth?.user?.id ?? null}::uuid)
    `);
    return c.json({ ok: true }, 201);
  });

  app.post('/solutions/:id/releases', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { version?: string; title?: string; releaseNotes?: string } | null;
    if (!body?.version?.trim() || !body.title?.trim()) return c.json({ error: 'Version and title are required' }, 400);
    const inserted = rowsOf(await db.execute(sql`
      INSERT INTO solutions_releases (org_id, solution_id, version, title, release_notes)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.version.trim()}, ${body.title.trim()}, ${body.releaseNotes ?? ''})
      RETURNING id, status
    `));
    return c.json({ data: inserted[0] }, 201);
  });

  app.post('/releases/:id/publish', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const updated = rowsOf(await db.execute(sql`
      UPDATE solutions_releases SET status = 'published', published_at = now(), updated_at = now()
       WHERE id = ${c.req.param('id')}::uuid AND org_id = ${orgId}::uuid
       RETURNING id, status
    `));
    if (!updated[0]) return c.json({ error: 'Release not found' }, 404);
    return c.json({ data: updated[0] });
  });

  app.post('/solutions/:id/notices', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { kind?: string; title?: string; body?: string; windowStart?: string; windowEnd?: string } | null;
    if (!body?.title?.trim() || !['maintenance', 'upgrade', 'downtime'].includes(body.kind ?? '')) {
      return c.json({ error: 'Kind and title are required' }, 400);
    }
    const inserted = rowsOf(await db.execute(sql`
      INSERT INTO solutions_notices (org_id, solution_id, kind, title, body, window_start, window_end)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.kind}, ${body.title.trim()}, ${body.body ?? ''}, ${body.windowStart ?? null}::timestamptz, ${body.windowEnd ?? null}::timestamptz)
      RETURNING id, status
    `));
    return c.json({ data: inserted[0] }, 201);
  });

  app.post('/notices/:id/publish', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const updated = rowsOf(await db.execute(sql`
      UPDATE solutions_notices SET status = 'published', published_at = now(), updated_at = now()
       WHERE id = ${c.req.param('id')}::uuid AND org_id = ${orgId}::uuid
       RETURNING id, status
    `));
    if (!updated[0]) return c.json({ error: 'Notice not found' }, 404);
    return c.json({ data: updated[0] });
  });

  app.post('/solutions/:id/plans', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { name?: string; cadence?: string; leadDays?: number } | null;
    if (!body?.name?.trim() || !['monthly', 'quarterly', 'semiannual', 'annual'].includes(body.cadence ?? '')) {
      return c.json({ error: 'Name and cadence are required' }, 400);
    }
    const inserted = rowsOf(await db.execute(sql`
      INSERT INTO solutions_maintenance_plans (org_id, solution_id, name, cadence, lead_days)
      VALUES (${orgId}::uuid, ${c.req.param('id')}::uuid, ${body.name.trim()}, ${body.cadence}, ${body.leadDays ?? 7})
      RETURNING id, name
    `));
    return c.json({ data: inserted[0] }, 201);
  });

  return app;
}
