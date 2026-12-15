import { safeFetch } from './urlSafety';
import { normalizePbxFqdn } from './yeastarFqdn';

/** Documented Partner Portal API host. Callers cannot point this client elsewhere. */
export const YEASTAR_PARTNER_API_ORIGIN = 'https://openapi.partner.yeastar.com';
const TIMEOUT_MS = 20_000;
export const YEASTAR_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const USER_AGENT = 'OpenAPI';
const MAX_PAGES = 40;

const PARTNER_READ_PATHS = new Set([
  '/auth/openapi/v1/oauth/token',
  '/pricing/openapi/purchase/v1/product_list',
  '/product/openapi/instance_product/v1/client/instance_product_list',
]);

const PBX_READ_PATHS = new Set([
  '/openapi/v1.0/get_token',
  '/openapi/v1.0/system/information',
  '/openapi/v1.0/extension/list',
  '/openapi/v1.0/trunk/list',
  '/openapi/v1.0/inbound_route/list',
]);

export class YeastarApiError extends Error {
  constructor(readonly status: string, message: string) {
    super(message);
    this.name = 'YeastarApiError';
  }
}

export interface YeastarPartnerCredentials {
  clientId: string;
  clientSecret: string;
}

export interface YeastarPbxCredentials {
  fqdn: string;
  clientId: string;
  clientSecret: string;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function asArray(value: unknown): JsonRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    return row ? [row] : [];
  });
}

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function integer(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

export interface YeastarCloudPbxRecord {
  fqdn: string;
  productNo: string | null;
  name: string | null;
  customerLabel: string | null;
  planName: string | null;
  planStatus: string | null;
}

export interface YeastarPbxInventory {
  deviceName: string | null;
  serial: string | null;
  firmwareVersion: string | null;
  extensionCount: number;
  trunkCount: number;
  inboundRouteCount: number;
}

export class YeastarPartnerClient {
  constructor(
    private readonly credentials: YeastarPartnerCredentials,
    private readonly fetchImpl: typeof safeFetch = safeFetch,
  ) {}

  async probe(): Promise<void> {
    await this.token();
  }

  async listCloudPbxs(): Promise<YeastarCloudPbxRecord[]> {
    const token = await this.token();
    const products = await this.partnerGet('/pricing/openapi/purchase/v1/product_list', token);
    const productIds = asArray(products.result).flatMap((row) => {
      const name = text(row.name);
      const productId = integer(row.productId);
      if (!productId || !isCloudName(name)) return [];
      return [productId];
    });
    const seen = new Map<string, YeastarCloudPbxRecord>();
    for (const productId of productIds) {
      for (const row of await this.productPages(token, productId)) {
        const fqdn = normalizePbxFqdn(text(row.url) ?? '');
        if (!fqdn || seen.has(fqdn)) continue;
        const endUser = asRecord(row.endUserInfo);
        seen.set(fqdn, {
          fqdn,
          productNo: text(row.productNo),
          name: text(row.planName),
          customerLabel: text(endUser?.companyName),
          planName: text(row.planName),
          planStatus: text(row.planStatus),
        });
      }
    }
    return [...seen.values()];
  }

  private async productPages(token: string, productId: number): Promise<JsonRecord[]> {
    const rows: JsonRecord[] = [];
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
      const body = await this.partnerGet(
        `/product/openapi/instance_product/v1/client/instance_product_list?productId=${productId}&pageNo=${pageNo}&pageSize=25`,
        token,
      );
      const result = asRecord(body.result);
      rows.push(...asArray(result?.results));
      const totalPage = integer(result?.totalPage) ?? 1;
      if (pageNo >= totalPage) break;
    }
    return rows;
  }

  private async token(): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      grant_type: 'pp_credentials',
    });
    const parsed = await this.request(`${YEASTAR_PARTNER_API_ORIGIN}/auth/openapi/v1/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
      body: body.toString(),
    }, 'partner');
    if (text(parsed.code) !== 'success') {
      throw new YeastarApiError(text(parsed.code) ?? 'token_failed', 'Yeastar Partner Portal token request failed');
    }
    const token = text(asRecord(parsed.result)?.token);
    if (!token) throw new YeastarApiError('token_failed', 'Yeastar Partner Portal token was missing');
    return token;
  }

  private async partnerGet(path: string, token: string): Promise<JsonRecord> {
    const parsed = await this.request(`${YEASTAR_PARTNER_API_ORIGIN}${path}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': USER_AGENT,
      },
    }, 'partner');
    if (text(parsed.code) !== 'success') {
      throw new YeastarApiError(text(parsed.code) ?? 'request_failed', 'Yeastar Partner Portal request failed');
    }
    return parsed;
  }

  private async request(url: string, init: RequestInit, kind: 'partner' | 'pbx'): Promise<JsonRecord> {
    assertReadUrl(url, kind);
    const response = await this.fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      body: typeof init.body === 'string' ? init.body : undefined,
      timeoutMs: TIMEOUT_MS,
      maxBytes: YEASTAR_MAX_RESPONSE_BYTES,
    });
    const raw = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new YeastarApiError('invalid_response', 'Yeastar returned a response that was not JSON');
    }
    const record = asRecord(parsed);
    if (!record) throw new YeastarApiError('invalid_response', 'Yeastar returned an unexpected response');
    return record;
  }
}

export class YeastarPbxClient {
  constructor(
    private readonly credentials: YeastarPbxCredentials,
    private readonly fetchImpl: typeof safeFetch = safeFetch,
  ) {}

  async inventory(): Promise<YeastarPbxInventory> {
    const fqdn = normalizePbxFqdn(this.credentials.fqdn);
    if (!fqdn) throw new YeastarApiError('invalid_host', 'Yeastar PBX host is not a public hostname');
    const token = await this.token(fqdn);
    const info = await this.pbxGet(fqdn, `/openapi/v1.0/system/information?access_token=${encodeURIComponent(token)}`);
    const data = asRecord(info.data);
    return {
      deviceName: text(data?.device_name),
      serial: text(data?.sn),
      firmwareVersion: text(data?.firmware_version),
      extensionCount: await this.count(fqdn, token, 'extension/list'),
      trunkCount: await this.count(fqdn, token, 'trunk/list'),
      inboundRouteCount: await this.count(fqdn, token, 'inbound_route/list'),
    };
  }

  private async count(fqdn: string, token: string, endpoint: string): Promise<number> {
    const body = await this.pbxGet(
      fqdn,
      `/openapi/v1.0/${endpoint}?page=1&page_size=1&access_token=${encodeURIComponent(token)}`,
    );
    return integer(body.total_number) ?? asArray(body.data).length;
  }

  private async token(fqdn: string): Promise<string> {
    const parsed = await this.request(`https://${fqdn}/openapi/v1.0/get_token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        username: this.credentials.clientId,
        password: this.credentials.clientSecret,
      }),
    }, 'pbx');
    if (integer(parsed.errcode) !== 0) {
      throw new YeastarApiError(String(parsed.errcode ?? 'token_failed'), 'Yeastar PBX token request failed');
    }
    const token = text(parsed.access_token);
    if (!token) throw new YeastarApiError('token_failed', 'Yeastar PBX token was missing');
    return token;
  }

  private async pbxGet(fqdn: string, path: string): Promise<JsonRecord> {
    const parsed = await this.request(`https://${fqdn}${path}`, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
    }, 'pbx');
    if (integer(parsed.errcode) !== 0) {
      throw new YeastarApiError(String(parsed.errcode ?? 'request_failed'), 'Yeastar PBX request failed');
    }
    return parsed;
  }

  private async request(url: string, init: RequestInit, kind: 'partner' | 'pbx'): Promise<JsonRecord> {
    assertReadUrl(url, kind);
    const response = await this.fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      body: typeof init.body === 'string' ? init.body : undefined,
      timeoutMs: TIMEOUT_MS,
      maxBytes: YEASTAR_MAX_RESPONSE_BYTES,
    });
    const raw = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new YeastarApiError('invalid_response', 'Yeastar returned a response that was not JSON');
    }
    const record = asRecord(parsed);
    if (!record) throw new YeastarApiError('invalid_response', 'Yeastar returned an unexpected response');
    return record;
  }
}

function isCloudName(name: string | null): boolean {
  if (!name) return false;
  const value = name.toLowerCase();
  return value.includes('cloud pbx') || value.includes('pce instance');
}

function assertReadUrl(url: string, kind: 'partner' | 'pbx'): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new YeastarApiError('method_not_allowed', 'Yeastar request URL is not a read used by this integration');
  }
  if (parsed.protocol !== 'https:') {
    throw new YeastarApiError('method_not_allowed', 'Yeastar request URL is not a read used by this integration');
  }
  if (kind === 'partner') {
    if (parsed.origin !== YEASTAR_PARTNER_API_ORIGIN || !PARTNER_READ_PATHS.has(parsed.pathname)) {
      throw new YeastarApiError('method_not_allowed', 'Yeastar Partner Portal path is not a read used by this integration');
    }
    return;
  }
  if (!PBX_READ_PATHS.has(parsed.pathname)) {
    throw new YeastarApiError('method_not_allowed', 'Yeastar PBX path is not a read used by this integration');
  }
}
