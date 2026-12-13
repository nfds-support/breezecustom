import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, runOutsideDbContext, withSystemDbAccessContext } from '../../db';
import { sqlTextArray } from '../../db/sqlValues';
import { decryptForColumn } from '../secretCrypto';
import { safeErrorMessage } from '../aiModels/safeDbError';
import { listHuduArticles, listHuduCompanies, normalizeHuduBaseUrl } from './client';

const KEY_TABLE = 'solutions_hudu_connections';
const KEY_COLUMN = 'api_key_encrypted';

type ConnectionRow = {
  id: string;
  partnerId: string;
  baseUrl: string;
  apiKeyEncrypted: string | null;
};

type MapRow = {
  id: string;
  orgId: string;
  huduCompanyId: string;
};

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

export function articleFingerprint(title: string, body: string, updatedAt: string | null): string {
  return createHash('sha256').update(`${title}\n${updatedAt ?? ''}\n${body}`).digest('hex');
}

async function articleTablesPresent(): Promise<boolean> {
  const rows = rowsOf<{ present: boolean }>(await db.execute(sql`
    SELECT to_regclass('public.solutions_hudu_articles') IS NOT NULL AS present
  `));
  return rows[0]?.present === true;
}

async function loadConnections(partnerId?: string): Promise<ConnectionRow[]> {
  return withSystemDbAccessContext(async () => rowsOf<ConnectionRow>(await db.execute(sql`
    SELECT id, partner_id AS "partnerId", base_url AS "baseUrl", api_key_encrypted AS "apiKeyEncrypted"
      FROM solutions_hudu_connections
     WHERE api_key_encrypted IS NOT NULL
       AND (${partnerId ?? null}::uuid IS NULL OR partner_id = ${partnerId ?? null}::uuid)
  `)), 'solutionsHudu.loadConnections');
}

async function recordRun(partnerId: string, patch: {
  companiesSeen?: number;
  articlesUpserted?: number;
  articlesArchived?: number;
  errorText?: string | null;
  status: string;
}): Promise<void> {
  await withSystemDbAccessContext(async () => {
    await db.execute(sql`
      INSERT INTO solutions_hudu_sync_runs (
        partner_id, finished_at, companies_seen, articles_upserted, articles_archived, error_text
      ) VALUES (
        ${partnerId}::uuid, now(), ${patch.companiesSeen ?? 0}, ${patch.articlesUpserted ?? 0},
        ${patch.articlesArchived ?? 0}, ${patch.errorText ?? null}
      )
    `);
    await db.execute(sql`
      UPDATE solutions_hudu_connections
         SET status = ${patch.status},
             last_sync_at = now(),
             last_error = ${patch.errorText ?? null},
             sync_requested_at = NULL,
             updated_at = now()
       WHERE partner_id = ${partnerId}::uuid
    `);
  }, 'solutionsHudu.recordRun');
}

async function replaceCompanies(partnerId: string, companies: Array<{ id: string; name: string }>): Promise<void> {
  await withSystemDbAccessContext(async () => {
    for (const company of companies) {
      await db.execute(sql`
        INSERT INTO solutions_hudu_companies (partner_id, hudu_company_id, name, seen_at)
        VALUES (${partnerId}::uuid, ${company.id}, ${company.name}, now())
        ON CONFLICT (partner_id, hudu_company_id)
        DO UPDATE SET name = EXCLUDED.name, seen_at = now()
      `);
    }
  }, 'solutionsHudu.replaceCompanies');
}

async function loadMaps(partnerId: string): Promise<MapRow[]> {
  if (!(await withSystemDbAccessContext(() => articleTablesPresent(), 'solutionsHudu.tables'))) return [];
  return withSystemDbAccessContext(async () => rowsOf<MapRow>(await db.execute(sql`
    SELECT id, org_id AS "orgId", hudu_company_id AS "huduCompanyId"
      FROM solutions_hudu_company_maps
     WHERE partner_id = ${partnerId}::uuid
  `)), 'solutionsHudu.loadMaps');
}

async function upsertArticle(map: MapRow, article: {
  id: string;
  name: string;
  slug: string | null;
  content: string;
  url: string | null;
  draft: boolean;
  updatedAt: string | null;
}): Promise<'upserted' | 'unchanged'> {
  const fingerprint = articleFingerprint(article.name, article.content, article.updatedAt);
  const existing = await withSystemDbAccessContext(async () => rowsOf<{ contentFingerprint: string; archivedAt: string | null }>(await db.execute(sql`
    SELECT content_fingerprint AS "contentFingerprint", archived_at AS "archivedAt"
      FROM solutions_hudu_articles
     WHERE org_id = ${map.orgId}::uuid AND hudu_article_id = ${article.id}
     LIMIT 1
  `)), 'solutionsHudu.readArticle');
  if (existing[0] && existing[0].contentFingerprint === fingerprint && existing[0].archivedAt == null) {
    return 'unchanged';
  }
  await withSystemDbAccessContext(async () => {
    await db.execute(sql`
      INSERT INTO solutions_hudu_articles (
        org_id, company_map_id, hudu_article_id, title, slug, body, hudu_url,
        hudu_updated_at, content_fingerprint, portal_visible, staff_only, draft, archived_at, updated_at
      ) VALUES (
        ${map.orgId}::uuid, ${map.id}::uuid, ${article.id}, ${article.name}, ${article.slug},
        ${article.content}, ${article.url}, ${article.updatedAt}::timestamptz, ${fingerprint},
        false, false, ${article.draft}, NULL, now()
      )
      ON CONFLICT (org_id, hudu_article_id) DO UPDATE SET
        title = EXCLUDED.title,
        slug = EXCLUDED.slug,
        body = EXCLUDED.body,
        hudu_url = EXCLUDED.hudu_url,
        hudu_updated_at = EXCLUDED.hudu_updated_at,
        content_fingerprint = EXCLUDED.content_fingerprint,
        draft = EXCLUDED.draft,
        archived_at = NULL,
        portal_visible = CASE
          WHEN EXCLUDED.draft THEN false
          ELSE solutions_hudu_articles.portal_visible
        END,
        updated_at = now()
    `);
  }, 'solutionsHudu.upsertArticle');
  return 'upserted';
}

/**
 * Predicate used when a mapped company is archived against the ids seen this
 * run. A bare `${seenIds}` interpolation is expanded by Drizzle into a tuple,
 * and an empty list becomes `ANY(())`, which Postgres rejects with SQLSTATE
 * 42601. `sqlTextArray` binds `ARRAY[]::text[]` or `ARRAY[$1::text, ...]::text[]`.
 */
export function archiveMissingSeenClause(seenIds: readonly string[]) {
  return sql`(
    ${seenIds.length === 0}
    OR NOT (hudu_article_id = ANY(${sqlTextArray(seenIds)}))
  )`;
}

async function archiveMissing(map: MapRow, seenIds: string[]): Promise<number> {
  return withSystemDbAccessContext(async () => {
    const result = await db.execute(sql`
      UPDATE solutions_hudu_articles
         SET archived_at = now(), portal_visible = false, updated_at = now()
       WHERE org_id = ${map.orgId}::uuid
         AND company_map_id = ${map.id}::uuid
         AND archived_at IS NULL
         AND ${archiveMissingSeenClause(seenIds)}
      RETURNING id
    `);
    return rowsOf(result).length;
  }, 'solutionsHudu.archiveMissing');
}

export async function syncHuduPartner(connection: ConnectionRow): Promise<void> {
  if (!connection.apiKeyEncrypted) {
    await recordRun(connection.partnerId, { status: 'disconnected', errorText: 'Hudu API key is not set' });
    return;
  }
  let baseUrl: string;
  try {
    baseUrl = normalizeHuduBaseUrl(connection.baseUrl);
  } catch (error) {
    await recordRun(connection.partnerId, { status: 'error', errorText: safeErrorMessage(error) });
    return;
  }
  const apiKey = decryptForColumn(KEY_TABLE, KEY_COLUMN, connection.apiKeyEncrypted);
  if (!apiKey) {
    await recordRun(connection.partnerId, { status: 'error', errorText: 'Hudu API key could not be opened' });
    return;
  }

  try {
    const companies = await runOutsideDbContext(() => listHuduCompanies(baseUrl, apiKey));
    await replaceCompanies(connection.partnerId, companies);
    const maps = await loadMaps(connection.partnerId);
    let upserted = 0;
    let archived = 0;
    for (const map of maps) {
      const articles = await runOutsideDbContext(() => listHuduArticles(baseUrl, apiKey, map.huduCompanyId));
      const seen: string[] = [];
      for (const article of articles) {
        seen.push(article.id);
        const outcome = await upsertArticle(map, article);
        if (outcome === 'upserted') upserted += 1;
      }
      archived += await archiveMissing(map, seen);
    }
    await recordRun(connection.partnerId, {
      status: 'connected',
      companiesSeen: companies.length,
      articlesUpserted: upserted,
      articlesArchived: archived,
    });
  } catch (error) {
    await recordRun(connection.partnerId, { status: 'error', errorText: safeErrorMessage(error) });
  }
}

export async function syncDueHuduConnections(mode: 'all' | 'requested'): Promise<void> {
  if (process.env.BREEZE_SOLUTIONS_ENABLED !== 'true' && mode === 'all') {
    // Connection rows exist from the core migration. Article tables exist only
    // after the solutions extension migrates. A full sweep still refreshes the
    // company catalog when a key is stored.
  }
  const connections = await loadConnections();
  for (const connection of connections) {
    if (mode === 'requested') {
      const requested = await withSystemDbAccessContext(async () => rowsOf<{ requested: boolean }>(await db.execute(sql`
        SELECT sync_requested_at IS NOT NULL AS requested
          FROM solutions_hudu_connections
         WHERE id = ${connection.id}::uuid
      `)), 'solutionsHudu.requested');
      if (!requested[0]?.requested) continue;
    }
    await syncHuduPartner(connection);
  }
}

export async function syncHuduPartnerById(partnerId: string): Promise<void> {
  const connections = await loadConnections(partnerId);
  for (const connection of connections) await syncHuduPartner(connection);
}
