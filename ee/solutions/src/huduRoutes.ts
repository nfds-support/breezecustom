import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import type { SolutionsDb, SolutionsRouteEnv } from './routes';

type Secrets = {
  encryptForColumn: (table: string, column: string, plaintext: string) => string;
};

type Auth = {
  scope?: string;
  partnerId?: string | null;
  partnerOrgAccess?: string | null;
  user?: { id?: string };
  canAccessOrg?: (orgId: string) => boolean;
  accessibleOrgIds?: string[] | null;
};

const KEY_TABLE = 'solutions_hudu_connections';
const KEY_COLUMN = 'api_key_encrypted';

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  return [];
}

function partnerManager(auth: Auth | undefined): string | null {
  if (!auth?.partnerId) return null;
  if (auth.scope === 'system') return auth.partnerId;
  if (auth.scope === 'partner' && auth.partnerOrgAccess === 'all') return auth.partnerId;
  return null;
}

function orgAllowed(auth: Auth | undefined, orgId: string): boolean {
  if (!auth) return false;
  if (typeof auth.canAccessOrg === 'function') return auth.canAccessOrg(orgId);
  if (auth.accessibleOrgIds == null) return true;
  return auth.accessibleOrgIds.includes(orgId);
}

function requireOrg(c: Context<SolutionsRouteEnv>): string | null {
  const auth = c.get('auth') as Auth | undefined;
  const orgId = c.req.query('orgId')?.trim();
  if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) return null;
  if (!orgAllowed(auth, orgId)) return null;
  return orgId;
}

export function sealHuduApiKey(secrets: Secrets, apiKey: string): string {
  return secrets.encryptForColumn(KEY_TABLE, KEY_COLUMN, apiKey);
}

export function createHuduRoutes(db: SolutionsDb, secrets: Secrets) {
  const app = new Hono<SolutionsRouteEnv>();

  app.get('/hudu/connection', async (c) => {
    const partnerId = partnerManager(c.get('auth') as Auth | undefined);
    if (!partnerId) return c.json({ error: 'Partner-wide access is required' }, 403);
    const row = rowsOf(await db.execute(sql`
      SELECT base_url AS "baseUrl", status, last_sync_at AS "lastSyncAt", last_error AS "lastError",
             (api_key_encrypted IS NOT NULL) AS "hasKey", sync_requested_at AS "syncRequestedAt"
        FROM solutions_hudu_connections
       WHERE partner_id = ${partnerId}::uuid
       LIMIT 1
    `))[0] ?? null;
    const runs = rowsOf(await db.execute(sql`
      SELECT id, started_at AS "startedAt", finished_at AS "finishedAt",
             companies_seen AS "companiesSeen", articles_upserted AS "articlesUpserted",
             articles_archived AS "articlesArchived", error_text AS "errorText"
        FROM solutions_hudu_sync_runs
       WHERE partner_id = ${partnerId}::uuid
       ORDER BY started_at DESC
       LIMIT 5
    `));
    return c.json({ data: { connection: row, runs, dark: !row?.hasKey } });
  });

  app.put('/hudu/connection', async (c) => {
    const auth = c.get('auth') as Auth | undefined;
    const partnerId = partnerManager(auth);
    if (!partnerId) return c.json({ error: 'Partner-wide access is required' }, 403);
    const body = await c.req.json().catch(() => null) as { baseUrl?: string; apiKey?: string } | null;
    const baseUrl = body?.baseUrl?.trim() ?? '';
    if (!/^https:\/\/[^\s]+$/i.test(baseUrl)) return c.json({ error: 'An https Hudu base URL is required' }, 400);
    const apiKey = body?.apiKey?.trim() ?? '';
    const encrypted = apiKey ? sealHuduApiKey(secrets, apiKey) : null;
    if (apiKey && !encrypted) return c.json({ error: 'The Hudu API key could not be stored' }, 500);
    const saved = rowsOf(await db.execute(sql`
      INSERT INTO solutions_hudu_connections (partner_id, base_url, api_key_encrypted, status, sync_requested_at, updated_at)
      VALUES (
        ${partnerId}::uuid,
        ${baseUrl.replace(/\/+$/, '')},
        ${encrypted},
        ${encrypted ? 'connected' : 'disconnected'},
        CASE WHEN ${encrypted}::text IS NULL THEN NULL ELSE now() END,
        now()
      )
      ON CONFLICT (partner_id) DO UPDATE SET
        base_url = EXCLUDED.base_url,
        api_key_encrypted = COALESCE(EXCLUDED.api_key_encrypted, solutions_hudu_connections.api_key_encrypted),
        status = CASE
          WHEN COALESCE(EXCLUDED.api_key_encrypted, solutions_hudu_connections.api_key_encrypted) IS NULL THEN 'disconnected'
          ELSE 'connected'
        END,
        sync_requested_at = CASE
          WHEN COALESCE(EXCLUDED.api_key_encrypted, solutions_hudu_connections.api_key_encrypted) IS NULL THEN NULL
          ELSE now()
        END,
        updated_at = now()
      RETURNING base_url AS "baseUrl", status, (api_key_encrypted IS NOT NULL) AS "hasKey"
    `));
    return c.json({ data: saved[0] });
  });

  app.post('/hudu/sync', async (c) => {
    const partnerId = partnerManager(c.get('auth') as Auth | undefined);
    if (!partnerId) return c.json({ error: 'Partner-wide access is required' }, 403);
    const updated = rowsOf(await db.execute(sql`
      UPDATE solutions_hudu_connections
         SET sync_requested_at = now(), updated_at = now()
       WHERE partner_id = ${partnerId}::uuid AND api_key_encrypted IS NOT NULL
       RETURNING id
    `));
    if (!updated[0]) return c.json({ error: 'Save a Hudu API key before syncing' }, 409);
    return c.json({ data: { requested: true } });
  });

  app.get('/hudu/companies', async (c) => {
    const partnerId = partnerManager(c.get('auth') as Auth | undefined);
    if (!partnerId) return c.json({ error: 'Partner-wide access is required' }, 403);
    const companies = rowsOf(await db.execute(sql`
      SELECT hudu_company_id AS "huduCompanyId", name, seen_at AS "seenAt"
        FROM solutions_hudu_companies
       WHERE partner_id = ${partnerId}::uuid
       ORDER BY name
    `));
    const maps = rowsOf(await db.execute(sql`
      SELECT org_id AS "orgId", hudu_company_id AS "huduCompanyId", hudu_company_name AS "huduCompanyName"
        FROM solutions_hudu_company_maps
       WHERE partner_id = ${partnerId}::uuid
    `));
    return c.json({ data: { companies, maps } });
  });

  app.put('/hudu/company-map', async (c) => {
    const auth = c.get('auth') as Auth | undefined;
    const partnerId = partnerManager(auth);
    if (!partnerId) return c.json({ error: 'Partner-wide access is required' }, 403);
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { huduCompanyId?: string } | null;
    const companyId = body?.huduCompanyId?.trim() ?? '';
    if (!companyId) return c.json({ error: 'A Hudu company is required' }, 400);
    const company = rowsOf(await db.execute(sql`
      SELECT name FROM solutions_hudu_companies
       WHERE partner_id = ${partnerId}::uuid AND hudu_company_id = ${companyId}
       LIMIT 1
    `))[0];
    if (!company) return c.json({ error: 'Sync Hudu before mapping a company' }, 409);
    const taken = rowsOf(await db.execute(sql`
      SELECT org_id AS "orgId" FROM solutions_hudu_company_maps
       WHERE partner_id = ${partnerId}::uuid AND hudu_company_id = ${companyId}
       LIMIT 1
    `))[0];
    if (taken && String(taken.orgId) !== orgId) {
      return c.json({ error: 'That Hudu company is already mapped to another organization' }, 409);
    }
    const saved = rowsOf(await db.execute(sql`
      INSERT INTO solutions_hudu_company_maps (org_id, partner_id, hudu_company_id, hudu_company_name, mapped_by)
      VALUES (${orgId}::uuid, ${partnerId}::uuid, ${companyId}, ${String(company.name)}, ${auth?.user?.id ?? null}::uuid)
      ON CONFLICT (org_id) DO UPDATE SET
        hudu_company_id = EXCLUDED.hudu_company_id,
        hudu_company_name = EXCLUDED.hudu_company_name,
        mapped_by = EXCLUDED.mapped_by,
        mapped_at = now()
      RETURNING org_id AS "orgId", hudu_company_id AS "huduCompanyId", hudu_company_name AS "huduCompanyName"
    `));
    await db.execute(sql`
      INSERT INTO organization_external_links (org_id, partner_id, system, external_id, label, created_by)
      VALUES (${orgId}::uuid, ${partnerId}::uuid, 'hudu', ${companyId}, ${String(company.name)}, ${auth?.user?.id ?? null}::uuid)
      ON CONFLICT (partner_id, system, external_id) DO UPDATE SET
        org_id = EXCLUDED.org_id,
        label = EXCLUDED.label,
        updated_at = now()
    `);
    return c.json({ data: saved[0] });
  });

  app.get('/hudu/articles', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const rows = rowsOf(await db.execute(sql`
      SELECT id, title, slug, portal_visible AS "portalVisible", staff_only AS "staffOnly",
             draft, archived_at AS "archivedAt", hudu_url AS "huduUrl"
        FROM solutions_hudu_articles
       WHERE org_id = ${orgId}::uuid
       ORDER BY title
    `));
    const links = rowsOf(await db.execute(sql`
      SELECT article_id AS "articleId", solution_id AS "solutionId"
        FROM solutions_hudu_article_links
       WHERE org_id = ${orgId}::uuid
    `));
    return c.json({ data: { articles: rows, links } });
  });

  app.patch('/hudu/articles/:id', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { portalVisible?: boolean; staffOnly?: boolean } | null;
    const current = rowsOf(await db.execute(sql`
      SELECT draft, archived_at AS "archivedAt" FROM solutions_hudu_articles
       WHERE id = ${c.req.param('id')}::uuid AND org_id = ${orgId}::uuid
       LIMIT 1
    `))[0];
    if (!current) return c.json({ error: 'Article not found' }, 404);
    if (body?.portalVisible === true && (current.draft === true || current.archivedAt)) {
      return c.json({ error: 'Draft or archived articles cannot be portal-visible' }, 409);
    }
    const updated = rowsOf(await db.execute(sql`
      UPDATE solutions_hudu_articles
         SET portal_visible = COALESCE(${body?.portalVisible ?? null}, portal_visible),
             staff_only = COALESCE(${body?.staffOnly ?? null}, staff_only),
             updated_at = now()
       WHERE id = ${c.req.param('id')}::uuid AND org_id = ${orgId}::uuid
       RETURNING id, portal_visible AS "portalVisible", staff_only AS "staffOnly"
    `));
    return c.json({ data: updated[0] });
  });

  app.post('/hudu/articles/:id/links', async (c) => {
    const orgId = requireOrg(c);
    if (!orgId) return c.json({ error: 'Organization is required' }, 400);
    const body = await c.req.json().catch(() => null) as { solutionId?: string } | null;
    if (!body?.solutionId) return c.json({ error: 'A solution is required' }, 400);
    const inserted = rowsOf(await db.execute(sql`
      INSERT INTO solutions_hudu_article_links (org_id, article_id, solution_id)
      SELECT ${orgId}::uuid, a.id, s.id
        FROM solutions_hudu_articles a
        JOIN solutions_solutions s ON s.id = ${body.solutionId}::uuid AND s.org_id = ${orgId}::uuid
       WHERE a.id = ${c.req.param('id')}::uuid AND a.org_id = ${orgId}::uuid
      ON CONFLICT (article_id, solution_id) DO NOTHING
      RETURNING id
    `));
    return c.json({ data: inserted[0] ?? { linked: true } }, 201);
  });

  return app;
}
