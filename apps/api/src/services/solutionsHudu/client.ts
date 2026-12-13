import { safeFetch } from '../urlSafety';

const TIMEOUT_MS = 20_000;
const MAX_PAGES = 40;
const MAX_BYTES = 8 * 1024 * 1024;

export type HuduCompany = { id: string; name: string };
export type HuduArticle = {
  id: string;
  name: string;
  slug: string | null;
  content: string;
  url: string | null;
  draft: boolean;
  updatedAt: string | null;
  companyId: string | null;
};

export class HuduHttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'HuduHttpError';
  }
}

export function normalizeHuduBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Hudu base URL must be an https URL');
  }
  if (parsed.protocol !== 'https:') throw new Error('Hudu base URL must use https');
  if (parsed.username || parsed.password) throw new Error('Hudu base URL must not include credentials');
  return parsed.origin;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new HuduHttpError(response.status, 'Hudu response was too large');
  if (!response.ok) throw new HuduHttpError(response.status, `Hudu returned HTTP ${response.status}`);
  if (!text) return {};
  return JSON.parse(text) as unknown;
}

async function huduGet(baseUrl: string, apiKey: string, path: string): Promise<unknown> {
  const response = await safeFetch(`${baseUrl}${path}`, {
    method: 'GET',
    headers: { 'x-api-key': apiKey, accept: 'application/json' },
    timeoutMs: TIMEOUT_MS,
  });
  return readJson(response);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

export async function listHuduCompanies(baseUrl: string, apiKey: string): Promise<HuduCompany[]> {
  const companies: HuduCompany[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = asRecord(await huduGet(baseUrl, apiKey, `/api/v1/companies?page=${page}`));
    const rows = Array.isArray(body?.companies) ? body.companies : [];
    if (rows.length === 0) break;
    for (const row of rows) {
      const record = asRecord(row);
      const id = textId(record?.id);
      const name = typeof record?.name === 'string' ? record.name.trim() : '';
      if (id && name) companies.push({ id, name });
    }
    if (rows.length < 25) break;
  }
  return companies;
}

export async function listHuduArticles(baseUrl: string, apiKey: string, companyId: string): Promise<HuduArticle[]> {
  const articles: HuduArticle[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = asRecord(await huduGet(
      baseUrl,
      apiKey,
      `/api/v1/articles?company_id=${encodeURIComponent(companyId)}&page=${page}`,
    ));
    const rows = Array.isArray(body?.articles) ? body.articles : [];
    if (rows.length === 0) break;
    for (const row of rows) {
      const record = asRecord(row);
      const id = textId(record?.id);
      const name = typeof record?.name === 'string' ? record.name.trim() : '';
      if (!id || !name) continue;
      const company = textId(record?.company_id);
      articles.push({
        id,
        name,
        slug: typeof record?.slug === 'string' ? record.slug : null,
        content: typeof record?.content === 'string' ? record.content : '',
        url: typeof record?.url === 'string' ? record.url : null,
        draft: record?.draft === true,
        updatedAt: typeof record?.updated_at === 'string' ? record.updated_at : null,
        companyId: company,
      });
    }
    if (rows.length < 25) break;
  }
  return articles.filter((article) => article.companyId === companyId);
}
