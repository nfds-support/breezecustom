import { z } from 'zod';
import {
  EdrProviderRequestError,
  type EdrErrorScope,
  type EdrRateLimiter,
  type GuardedFetch,
} from '../types';

export const CISCO_REGIONS = ['us', 'eu', 'apjc'] as const;
export type CiscoRegion = (typeof CISCO_REGIONS)[number];

export const CISCO_HOSTS: Record<CiscoRegion, { api: string; visibility: string }> = {
  us: { api: 'api.amp.cisco.com', visibility: 'visibility.amp.cisco.com' },
  eu: { api: 'api.eu.amp.cisco.com', visibility: 'visibility.eu.amp.cisco.com' },
  apjc: { api: 'api.apjc.amp.cisco.com', visibility: 'visibility.apjc.amp.cisco.com' },
};

export const CISCO_HOST_ALLOWLIST = [
  'api.amp.cisco.com',
  'api.eu.amp.cisco.com',
  'api.apjc.amp.cisco.com',
  'visibility.amp.cisco.com',
  'visibility.eu.amp.cisco.com',
  'visibility.apjc.amp.cisco.com',
] as const;

export const CISCO_PAGE_SIZE = 100;
export const CISCO_MAX_PAGES = { organizations: 20, customers: 50, devices: 100, computers: 50, events: 40 } as const;

const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 500;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_AFTER_MS = 5_000;
const MAX_RETRY_AFTER_MS = 120_000;
const TOKEN_SKEW_MS = 30_000;

const str = z.string().nullish();
const num = z.number().nullish();

const tokenSchema = z.object({
  access_token: z.string().min(8),
  expires_in: z.number().optional(),
}).passthrough();

const orgSchema = z.object({
  name: str,
  organizationIdentifier: str,
  organization_identifier: str,
}).passthrough();

const customerSchema = z.object({
  guid: str,
  customerGuid: str,
  customer_guid: str,
  businessGuid: str,
  name: str,
  organizationIdentifier: str,
  organization_identifier: str,
}).passthrough();

const deviceSchema = z.object({
  guid: str,
  device_guid: str,
  connector_guid: str,
  hostname: str,
  operatingSystem: str,
  operating_system: str,
  connectorVersion: str,
  connector_version: str,
  lastSeen: str,
  last_seen: str,
  last_seen_at: str,
  active: z.boolean().nullish(),
  isolation: z.union([
    z.string(),
    z.object({ status: str, available: z.boolean().nullish() }).passthrough(),
  ]).nullish(),
  isolation_status: str,
  policy: z.object({ name: str }).passthrough().nullish(),
  networkAddresses: z.array(z.object({ mac: str, ip: str }).passthrough()).nullish(),
  network_addresses: z.array(z.object({ mac: str, ip: str }).passthrough()).nullish(),
  internal_ips: z.array(z.string()).nullish(),
  external_ip: str,
}).passthrough();

const eventSchema = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  date: str,
  timestamp: num,
  event_type: str,
  event_type_id: num,
  detection: str,
  detection_id: z.union([z.string(), z.number()]).nullish(),
  connector_guid: str,
  severity: str,
  computer: z.object({
    connector_guid: str,
    hostname: str,
  }).passthrough().nullish(),
  file: z.object({
    file_name: str,
    file_path: str,
    disposition: str,
    identity: z.object({ sha256: str }).passthrough().nullish(),
    parent: z.object({ file_name: str }).passthrough().nullish(),
  }).passthrough().nullish(),
  techniques: z.array(z.string()).nullish(),
}).passthrough();

const envelopeSchema = z.object({
  data: z.unknown(),
  meta: z.object({ start: num, size: num, total: num }).passthrough().nullish(),
  metadata: z.object({
    results: z.object({
      total: num,
      current_item_count: num,
      index: num,
      items_per_page: num,
    }).passthrough().nullish(),
    links: z.object({ next: str }).passthrough().nullish(),
  }).passthrough().nullish(),
}).passthrough();

export type CiscoOrg = { organizationIdentifier: string; name: string };
export type CiscoCustomer = {
  guid: string;
  name: string;
  organizationIdentifier: string | null;
  parentOrgId: string;
};
export type CiscoDevice = z.infer<typeof deviceSchema>;
export type CiscoEvent = z.infer<typeof eventSchema>;

export type CiscoAuthMode = 'oauth' | 'basic';

export interface CiscoClientOptions {
  creds: { clientId: string; clientSecret: string; region: CiscoRegion };
  fetch: GuardedFetch;
  limiter: EdrRateLimiter;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
}

function parseRetryAfterMs(headers: Headers): number {
  const raw = headers.get('retry-after') ?? headers.get('x-ratelimit-reset');
  if (!raw) return DEFAULT_RETRY_AFTER_MS;
  const trimmed = raw.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) ms = Number.parseInt(trimmed, 10) * 1000;
  else {
    const at = Date.parse(trimmed);
    ms = Number.isNaN(at) ? DEFAULT_RETRY_AFTER_MS : Math.max(0, at - Date.now());
  }
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

function basicHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, 'utf8').toString('base64')}`;
}

/**
 * Read-only Cisco Secure Endpoint client.
 *
 * Auth: the current XDR / Secure Client Cloud Management client-credentials
 * flow first. A 401 on the visibility token falls back to AMP console Basic
 * (client id + API key). Error text never includes the secret, the token, or
 * a response body.
 */
export class CiscoSecureEndpointClient {
  readonly region: CiscoRegion;
  readonly apiHost: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly visibilityHost: string;
  private readonly fetchImpl: GuardedFetch;
  private readonly limiter: EdrRateLimiter;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private authMode: CiscoAuthMode | null = null;
  private bearer: { token: string; expiresAt: number } | null = null;

  constructor(o: CiscoClientOptions) {
    this.clientId = o.creds.clientId;
    this.clientSecret = o.creds.clientSecret;
    this.region = o.creds.region;
    this.apiHost = CISCO_HOSTS[o.creds.region].api;
    this.visibilityHost = CISCO_HOSTS[o.creds.region].visibility;
    this.fetchImpl = o.fetch;
    this.limiter = o.limiter;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = o.now ?? Date.now;
  }

  get mode(): CiscoAuthMode | null {
    return this.authMode;
  }

  private fail(
    message: string,
    o: { code: string; reauth?: boolean; scope: EdrErrorScope; retryAfterMs?: number },
  ): EdrProviderRequestError {
    let safe = message;
    for (const secret of [this.clientSecret, this.clientId, this.bearer?.token]) {
      if (secret) safe = safe.split(secret).join('[redacted]');
    }
    return new EdrProviderRequestError(safe, {
      code: o.code, reauth: o.reauth ?? false, scope: o.scope, retryAfterMs: o.retryAfterMs,
    });
  }

  private async request(
    url: string,
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
    scope: EdrErrorScope,
    label: string,
  ): Promise<{ status: number; headers: Headers; text: string }> {
    let attempt = 0;
    for (;;) {
      attempt += 1;
      await this.limiter.acquire();
      let status = 0;
      let headers = new Headers();
      let text = '';
      let networkError = false;
      try {
        const res = await this.fetchImpl(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          timeoutMs: this.timeoutMs,
        });
        status = res.status;
        headers = res.headers;
        text = await res.text();
      } catch (error) {
        if (error instanceof EdrProviderRequestError) throw error;
        networkError = true;
      }
      if (!networkError && status !== 429 && status < 500) return { status, headers, text };
      if (attempt >= MAX_ATTEMPTS) {
        if (networkError) {
          throw this.fail(`${label} failed`, { code: 'upstream_error', scope });
        }
        throw this.fail(`${label} failed (${status})`, {
          code: status === 429 ? 'rate_limited' : 'upstream_error',
          scope,
          retryAfterMs: status === 429 ? parseRetryAfterMs(headers) : undefined,
        });
      }
      const wait = !networkError && status === 429 ? parseRetryAfterMs(headers) : BACKOFF_BASE_MS * attempt;
      await this.sleep(wait);
    }
  }

  private parseJson(text: string, label: string, scope: EdrErrorScope): unknown {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw this.fail(`${label} returned a non-JSON body`, { code: 'vendor_error', scope });
    }
  }

  private classify(status: number, label: string, scope: EdrErrorScope, reauthOn401: boolean): never {
    if (status === 401) {
      throw this.fail(`${label} was unauthorized`, { code: 'unauthorized', reauth: reauthOn401, scope: 'connection' });
    }
    if (status === 403) {
      throw this.fail(`${label} was forbidden`, { code: 'forbidden', reauth: false, scope });
    }
    if (status === 404) {
      throw this.fail(`${label} was not found`, { code: 'not_found', reauth: false, scope });
    }
    throw this.fail(`${label} failed (${status})`, { code: 'vendor_error', reauth: false, scope });
  }

  async authenticate(): Promise<CiscoAuthMode> {
    if (this.authMode && this.bearer && this.bearer.expiresAt > this.now()) return this.authMode;
    if (this.authMode === 'basic') return 'basic';
    try {
      await this.oauth();
      this.authMode = 'oauth';
      return 'oauth';
    } catch (e) {
      if (!(e instanceof EdrProviderRequestError) || e.code !== 'unauthorized') throw e;
      await this.probeBasic();
      this.authMode = 'basic';
      this.bearer = null;
      return 'basic';
    }
  }

  private async oauth(): Promise<void> {
    const vis = await this.request(
      `https://${this.visibilityHost}/iroh/oauth2/token`,
      {
        method: 'POST',
        headers: {
          Authorization: basicHeader(this.clientId, this.clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: 'grant_type=client_credentials',
      },
      'connection',
      'Cisco visibility token',
    );
    if (vis.status === 401 || vis.status === 403) {
      throw this.fail('Cisco visibility token was unauthorized', { code: 'unauthorized', reauth: true, scope: 'connection' });
    }
    if (vis.status < 200 || vis.status >= 300) this.classify(vis.status, 'Cisco visibility token', 'connection', true);
    const visTok = tokenSchema.safeParse(this.parseJson(vis.text, 'Cisco visibility token', 'connection'));
    if (!visTok.success) {
      throw this.fail('Cisco visibility token was malformed', { code: 'vendor_error', scope: 'connection' });
    }

    const se = await this.request(
      `https://${this.apiHost}/v3/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${visTok.data.access_token}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: 'grant_type=client_credentials',
      },
      'connection',
      'Cisco Secure Endpoint token',
    );
    if (se.status === 401 || se.status === 403) {
      throw this.fail('Cisco Secure Endpoint token was unauthorized', { code: 'unauthorized', reauth: true, scope: 'connection' });
    }
    if (se.status < 200 || se.status >= 300) this.classify(se.status, 'Cisco Secure Endpoint token', 'connection', true);
    const seTok = tokenSchema.safeParse(this.parseJson(se.text, 'Cisco Secure Endpoint token', 'connection'));
    if (!seTok.success) {
      throw this.fail('Cisco Secure Endpoint token was malformed', { code: 'vendor_error', scope: 'connection' });
    }
    const ttl = (visTok.data.expires_in ?? 600) * 1000;
    this.bearer = { token: seTok.data.access_token, expiresAt: this.now() + Math.max(ttl - TOKEN_SKEW_MS, 30_000) };
  }

  private async probeBasic(): Promise<void> {
    const res = await this.request(
      `https://${this.apiHost}/v1/version`,
      { method: 'GET', headers: { Authorization: basicHeader(this.clientId, this.clientSecret), Accept: 'application/json' } },
      'connection',
      'Cisco Secure Endpoint version',
    );
    if (res.status === 401 || res.status === 403) {
      throw this.fail('Cisco Secure Endpoint rejected the client credentials', {
        code: 'unauthorized', reauth: true, scope: 'connection',
      });
    }
    if (res.status < 200 || res.status >= 300) this.classify(res.status, 'Cisco Secure Endpoint version', 'connection', true);
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const mode = await this.authenticate();
    if (mode === 'basic') {
      return { Authorization: basicHeader(this.clientId, this.clientSecret), Accept: 'application/json' };
    }
    if (!this.bearer || this.bearer.expiresAt <= this.now()) await this.oauth();
    return { Authorization: `Bearer ${this.bearer!.token}`, Accept: 'application/json' };
  }

  private async getJson(path: string, query: URLSearchParams | undefined, scope: EdrErrorScope, label: string): Promise<unknown> {
    const headers = await this.authHeaders();
    const url = `https://${this.apiHost}${path}${query && [...query.keys()].length ? `?${query}` : ''}`;
    const res = await this.request(url, { method: 'GET', headers }, scope, label);
    if (res.status === 401) {
      this.bearer = null;
      this.authMode = this.authMode === 'oauth' ? null : this.authMode;
      const retryHeaders = await this.authHeaders();
      const retry = await this.request(url, { method: 'GET', headers: retryHeaders }, scope, label);
      if (retry.status < 200 || retry.status >= 300) this.classify(retry.status, label, scope, true);
      return this.parseJson(retry.text, label, scope);
    }
    if (res.status < 200 || res.status >= 300) this.classify(res.status, label, scope, scope === 'connection');
    return this.parseJson(res.text, label, scope);
  }

  private items(raw: unknown): unknown[] {
    const env = envelopeSchema.safeParse(raw);
    if (!env.success) return Array.isArray(raw) ? raw : [];
    if (Array.isArray(env.data.data)) return env.data.data;
    if (env.data.data && typeof env.data.data === 'object') return [env.data.data];
    return [];
  }

  private v3Done(raw: unknown, start: number, got: number): boolean {
    const env = envelopeSchema.safeParse(raw);
    const total = env.success ? env.data.meta?.total : undefined;
    if (typeof total === 'number') return start + got >= total;
    return got < CISCO_PAGE_SIZE;
  }

  private v1Done(raw: unknown, got: number): boolean {
    const env = envelopeSchema.safeParse(raw);
    if (env.success && env.data.metadata?.links?.next) return false;
    return got === 0 || got < 500;
  }

  async listOrganizations(): Promise<CiscoOrg[]> {
    const out: CiscoOrg[] = [];
    for (let page = 0; page < CISCO_MAX_PAGES.organizations; page++) {
      const start = page * CISCO_PAGE_SIZE;
      const raw = await this.getJson(
        '/v3/organizations',
        new URLSearchParams({ start: String(start), size: String(CISCO_PAGE_SIZE) }),
        'connection',
        'Cisco organizations',
      );
      const batch = this.items(raw).map((row) => orgSchema.safeParse(row)).filter((p) => p.success).map((p) => p.data);
      for (const o of batch) {
        const id = (o.organizationIdentifier ?? o.organization_identifier ?? '').trim();
        if (!id) continue;
        out.push({ organizationIdentifier: id, name: (o.name ?? '').trim() || id });
      }
      if (this.v3Done(raw, start, batch.length)) return out;
    }
    throw this.fail('Cisco organizations exceeded the page cap', { code: 'too_many_organizations', scope: 'connection' });
  }

  async listMsspCustomers(parentOrgId: string): Promise<CiscoCustomer[] | null> {
    const out: CiscoCustomer[] = [];
    try {
      for (let page = 0; page < CISCO_MAX_PAGES.customers; page++) {
        const start = page * CISCO_PAGE_SIZE;
        const raw = await this.getJson(
          `/v3/organizations/${encodeURIComponent(parentOrgId)}/mssp/customers`,
          new URLSearchParams({ start: String(start), size: String(CISCO_PAGE_SIZE) }),
          'tenant',
          'Cisco MSSP customers',
        );
        const batch = this.items(raw).map((row) => customerSchema.safeParse(row)).filter((p) => p.success).map((p) => p.data);
        for (const c of batch) {
          const guid = (c.guid ?? c.customerGuid ?? c.customer_guid ?? c.businessGuid ?? '').trim();
          if (!guid) continue;
          const orgId = (c.organizationIdentifier ?? c.organization_identifier ?? '').trim() || null;
          out.push({
            guid,
            name: (c.name ?? '').trim() || guid,
            organizationIdentifier: orgId,
            parentOrgId,
          });
        }
        if (this.v3Done(raw, start, batch.length)) return out;
      }
      throw this.fail('Cisco MSSP customers exceeded the page cap', { code: 'too_many_customers', scope: 'tenant' });
    } catch (e) {
      if (e instanceof EdrProviderRequestError && (e.code === 'forbidden' || e.code === 'not_found')) return null;
      throw e;
    }
  }

  async listV1MsspCustomers(): Promise<CiscoCustomer[] | null> {
    try {
      const raw = await this.getJson('/v1/mssp/customers', undefined, 'connection', 'Cisco MSSP customers');
      const out: CiscoCustomer[] = [];
      for (const row of this.items(raw)) {
        const parsed = customerSchema.safeParse(row);
        if (!parsed.success) continue;
        const c = parsed.data;
        const guid = (c.guid ?? c.customerGuid ?? c.customer_guid ?? c.businessGuid ?? '').trim();
        if (!guid) continue;
        out.push({
          guid,
          name: (c.name ?? '').trim() || guid,
          organizationIdentifier: (c.organizationIdentifier ?? c.organization_identifier ?? '').trim() || null,
          parentOrgId: 'v1',
        });
      }
      return out;
    } catch (e) {
      if (e instanceof EdrProviderRequestError && (e.code === 'forbidden' || e.code === 'not_found')) return null;
      throw e;
    }
  }

  async listDevices(organizationIdentifier: string): Promise<CiscoDevice[]> {
    const out: CiscoDevice[] = [];
    for (let page = 0; page < CISCO_MAX_PAGES.devices; page++) {
      const start = page * CISCO_PAGE_SIZE;
      const raw = await this.getJson(
        `/v3/organizations/${encodeURIComponent(organizationIdentifier)}/devices`,
        new URLSearchParams({ start: String(start), size: String(CISCO_PAGE_SIZE) }),
        'tenant',
        'Cisco devices',
      );
      const batch = this.items(raw).map((row) => deviceSchema.safeParse(row)).filter((p) => p.success).map((p) => p.data);
      out.push(...batch);
      if (this.v3Done(raw, start, batch.length)) return out;
    }
    throw this.fail('Cisco devices exceeded the page cap', { code: 'too_many_devices', scope: 'tenant' });
  }

  async listComputers(): Promise<CiscoDevice[]> {
    const out: CiscoDevice[] = [];
    for (let page = 0; page < CISCO_MAX_PAGES.computers; page++) {
      const offset = page * 500;
      const raw = await this.getJson(
        '/v1/computers',
        new URLSearchParams({ offset: String(offset), limit: '500' }),
        'tenant',
        'Cisco computers',
      );
      const batch = this.items(raw).map((row) => deviceSchema.safeParse(row)).filter((p) => p.success).map((p) => p.data);
      out.push(...batch);
      if (this.v1Done(raw, batch.length)) return out;
    }
    throw this.fail('Cisco computers exceeded the page cap', { code: 'too_many_devices', scope: 'tenant' });
  }

  async listEvents(startDate: Date): Promise<CiscoEvent[]> {
    const out: CiscoEvent[] = [];
    for (let page = 0; page < CISCO_MAX_PAGES.events; page++) {
      const offset = page * 500;
      const raw = await this.getJson(
        '/v1/events',
        new URLSearchParams({
          start_date: startDate.toISOString(),
          offset: String(offset),
          limit: '500',
        }),
        'tenant',
        'Cisco events',
      );
      const batch = this.items(raw).map((row) => eventSchema.safeParse(row)).filter((p) => p.success).map((p) => p.data);
      out.push(...batch);
      if (this.v1Done(raw, batch.length)) return out;
    }
    throw this.fail('Cisco events exceeded the page cap', { code: 'too_many_events', scope: 'tenant' });
  }
}
