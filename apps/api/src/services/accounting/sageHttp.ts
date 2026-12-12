/**
 * Sage Accounting (Business Cloud) HTTP boundary. OAuth, business listing, and
 * business-scoped API calls live here. The accounting core never imports this
 * module. Failures become AccountingProviderError at this boundary.
 *
 * Official endpoints (Sage Accounting API v3.1):
 * - authorize: https://www.sageone.com/oauth2/auth/central?filter=apiv3.1
 * - token: https://oauth.accounting.sage.com/token
 * - API: https://api.accounting.sage.com/v3.1
 * Access tokens last 300 seconds. Refresh tokens last 31 days and rotate.
 * Business-scoped calls send X-Business. GET /businesses does not.
 */
import { runOutsideDbContext } from '../../db';
import { sageOAuthConfig } from '../../config/env';
import {
  AccountingProviderError, DEFAULT_RATE_LIMIT_DELAY_MS, type AccountingProviderErrorKind,
} from './accountingProviderError';
import { withProviderCallSlot } from './accountingRateLimit';
import { parseRetryAfterMs } from './retryAfter';
import type { ConnectionTokens, ProviderTenant, RateLimitSpec } from './types';

export const SAGE_AUTHORIZE_URL = 'https://www.sageone.com/oauth2/auth/central';
export const SAGE_TOKEN_URL = 'https://oauth.accounting.sage.com/token';
export const SAGE_API_BASE = 'https://api.accounting.sage.com/v3.1';
export const SAGE_SCOPE = 'full_access';
export const SAGE_REQUEST_TIMEOUT_MS = 15_000;
/** Sage publishes no numeric rate limit in the docs read for this provider.
 *  This is a local ceiling so the shared limiter has a spec. HTTP 429 is still
 *  classified as rate_limited. */
export const SAGE_RATE_LIMIT: RateLimitSpec = {
  perConnection: { limit: 60, windowSeconds: 60 },
  maxConcurrentPerConnection: 5,
  appWide: null,
  dailyPerConnection: null,
};

export type SageTokenGrant =
  | { grantType: 'authorization_code'; code: string }
  | { grantType: 'refresh_token'; refreshToken: string };

export interface SageCallContext {
  connectionId: string;
  businessId: string;
  accessToken: string;
  rate: RateLimitSpec;
  timeoutMs?: number;
}

interface SageTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  error?: string;
}

interface SageList<T> {
  $items?: T[];
  $next?: string | null;
  $page?: number;
  $total?: number;
}

function providerError(init: {
  kind: AccountingProviderErrorKind; operation: string; message: string; httpStatus?: number;
  providerMessage?: string; retryAfterMs?: number; cause?: unknown;
}): AccountingProviderError {
  return new AccountingProviderError({
    provider: 'sage',
    ...init,
    throttleSource: init.kind === 'rate_limited' ? 'provider' : undefined,
  });
}

async function sageRoundTrip(operation: string, url: string, init: RequestInit): Promise<{ response: Response; text: string }> {
  try {
    return await runOutsideDbContext(async () => {
      const response = await fetch(url, init);
      return { response, text: await response.text() };
    });
  } catch (err) {
    if (err instanceof AccountingProviderError) throw err;
    const name = err && typeof err === 'object' ? (err as { name?: unknown }).name : undefined;
    const failure = name === 'TimeoutError' || name === 'AbortError' ? 'timed out' : 'could not reach Sage';
    throw providerError({ kind: 'transient', operation, message: `${operation} ${failure}`, cause: err });
  }
}

function faultMessage(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as unknown;
    if (!body || typeof body !== 'object') return undefined;
    const record = body as Record<string, unknown>;
    const message = record.$message ?? record.message ?? record.error_description ?? record.error;
    return typeof message === 'string' ? message.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

export function sageApiError(operation: string, status: number, headers: Headers, text: string): AccountingProviderError {
  const providerMessage = faultMessage(text);
  if (status === 429) {
    return providerError({
      kind: 'rate_limited', operation, message: `${operation} was rate limited`, httpStatus: status,
      providerMessage, retryAfterMs: parseRetryAfterMs(headers.get('retry-after')) ?? DEFAULT_RATE_LIMIT_DELAY_MS,
    });
  }
  if (status === 401) {
    return providerError({ kind: 'reauth', operation, message: `${operation} was refused`, httpStatus: status, providerMessage });
  }
  if (status === 404) {
    return providerError({ kind: 'not_found', operation, message: `${operation} was not found`, httpStatus: status, providerMessage });
  }
  if (status === 400 || status === 403 || status === 409 || status === 422) {
    return providerError({ kind: 'validation', operation, message: providerMessage ?? `${operation} was rejected`, httpStatus: status, providerMessage });
  }
  return providerError({ kind: 'transient', operation, message: `${operation} failed`, httpStatus: status, providerMessage });
}

export async function requestSageTokens(grant: SageTokenGrant): Promise<ConnectionTokens> {
  const operation = grant.grantType === 'authorization_code' ? 'Sage token exchange' : 'Sage token refresh';
  const { clientId, clientSecret, redirectUri } = sageOAuthConfig();
  const body = new URLSearchParams();
  body.set('client_id', clientId);
  body.set('client_secret', clientSecret);
  body.set('grant_type', grant.grantType);
  if (grant.grantType === 'authorization_code') {
    body.set('code', grant.code);
    body.set('redirect_uri', redirectUri);
  } else {
    body.set('refresh_token', grant.refreshToken);
  }
  const { response, text } = await sageRoundTrip(operation, SAGE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    signal: AbortSignal.timeout(SAGE_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const message = faultMessage(text);
    if (response.status === 400 && (message === 'invalid_grant' || /invalid_grant/.test(text))) {
      throw providerError({ kind: 'reauth', operation, message: `${operation} was refused`, httpStatus: 400, providerMessage: message });
    }
    throw sageApiError(operation, response.status, response.headers, text);
  }
  let parsed: SageTokenResponse;
  try {
    parsed = JSON.parse(text) as SageTokenResponse;
  } catch {
    throw providerError({ kind: 'transient', operation, message: `${operation} returned invalid JSON` });
  }
  if (
    typeof parsed.access_token !== 'string' || !parsed.access_token
    || typeof parsed.refresh_token !== 'string' || !parsed.refresh_token
    || typeof parsed.expires_in !== 'number' || !(parsed.expires_in > 0)
  ) {
    throw providerError({ kind: 'transient', operation, message: `${operation} response was missing required fields` });
  }
  const now = Date.now();
  const refreshMs = typeof parsed.refresh_token_expires_in === 'number' && parsed.refresh_token_expires_in > 0
    ? parsed.refresh_token_expires_in * 1000
    : 31 * 24 * 60 * 60 * 1000;
  return {
    realmId: '',
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    accessTokenExpiresAt: new Date(now + parsed.expires_in * 1000),
    refreshTokenExpiresAt: new Date(now + refreshMs),
  };
}

/**
 * Sage access tokens are JWTs. The `jti` claim identifies this token. Sage
 * publishes no Xero-style auth-event id, so this claim is the grant identity
 * the tenant picker requires. A token without a usable jti fails closed.
 */
export function decodeSageAuthEventId(accessToken: string): string | null {
  const parts = accessToken.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown;
    if (!claims || typeof claims !== 'object') return null;
    const value = (claims as Record<string, unknown>).jti;
    return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function sageQuery(params: Record<string, string | number | boolean | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

async function sageFetch(operation: string, url: string, init: RequestInit, ctx?: SageCallContext): Promise<unknown> {
  const run = async () => {
    const { response, text } = await sageRoundTrip(operation, url, {
      ...init,
      signal: AbortSignal.timeout(ctx?.timeoutMs ?? SAGE_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw sageApiError(operation, response.status, response.headers, text);
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw providerError({ kind: 'transient', operation, message: `${operation} returned invalid JSON` });
    }
  };
  if (!ctx) return run();
  return withProviderCallSlot('sage', ctx.rate, ctx.connectionId, run);
}

export async function listSageBusinesses(accessToken: string): Promise<ProviderTenant[]> {
  const operation = 'Sage business list';
  const authEventId = decodeSageAuthEventId(accessToken);
  const tenants: ProviderTenant[] = [];
  let page = 1;
  for (let guard = 0; guard < 40; guard += 1) {
    const url = `${SAGE_API_BASE}/businesses${sageQuery({
      active_only: true, product_family: 'sbc_accounting', items_per_page: 100, page,
    })}`;
    const body = await sageFetch(operation, url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    }) as SageList<{ id?: string; displayed_as?: string; name?: string }> | null;
    const items = Array.isArray(body?.$items) ? body.$items : null;
    if (!items) throw providerError({ kind: 'transient', operation, message: `${operation} returned an unexpected shape` });
    for (const item of items) {
      if (typeof item?.id !== 'string' || !item.id) continue;
      tenants.push({
        tenantId: item.id,
        connectionRef: item.id,
        name: item.displayed_as || item.name || item.id,
        tenantType: 'BUSINESS',
        authEventId,
      });
    }
    if (!body?.$next) return tenants;
    page += 1;
  }
  throw providerError({ kind: 'transient', operation, message: `${operation} exceeded the page guard` });
}

/** Confirms the chosen business answers before a caller treats the grant as usable. */
export async function confirmSageBusiness(accessToken: string, businessId: string): Promise<{ name: string | null; isDemo: boolean | null }> {
  const operation = 'Sage business read';
  const body = await sageFetch(operation, `${SAGE_API_BASE}/businesses/${encodeURIComponent(businessId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'X-Business': businessId,
    },
  }) as { id?: string; name?: string; displayed_as?: string; is_demo?: boolean } | null;
  if (!body || body.id !== businessId) {
    throw providerError({ kind: 'validation', operation, message: 'Sage did not confirm the selected business' });
  }
  return {
    name: body.name || body.displayed_as || null,
    isDemo: typeof body.is_demo === 'boolean' ? body.is_demo : null,
  };
}

export async function sageApiGet<T>(ctx: SageCallContext, path: string, operation: string): Promise<T> {
  return sageFetch(operation, `${SAGE_API_BASE}/${path.replace(/^\//, '')}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: 'application/json',
      'X-Business': ctx.businessId,
    },
  }, ctx) as Promise<T>;
}

export async function sageApiWrite<T>(
  ctx: SageCallContext, method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown, operation: string,
): Promise<T> {
  return sageFetch(operation, `${SAGE_API_BASE}/${path.replace(/^\//, '')}`, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Business': ctx.businessId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, ctx) as Promise<T>;
}

export async function sageListAll<T>(ctx: SageCallContext, path: string, operation: string, extra: Record<string, string | number | boolean | undefined> = {}): Promise<{ items: T[]; overflowed: boolean }> {
  const items: T[] = [];
  for (let page = 1; page <= 50; page += 1) {
    const body = await sageApiGet<SageList<T>>(ctx, `${path}${sageQuery({ ...extra, items_per_page: 100, page, attributes: 'all' })}`, operation);
    const pageItems = Array.isArray(body?.$items) ? body.$items : null;
    if (!pageItems) throw providerError({ kind: 'transient', operation, message: `${operation} returned an unexpected shape` });
    items.push(...pageItems);
    if (!body.$next) return { items, overflowed: false };
  }
  return { items, overflowed: true };
}

export function requireSageBody<T extends object>(body: T | null, operation: string): T {
  if (body === null || typeof body !== 'object') {
    throw providerError({ kind: 'transient', operation, message: `${operation} returned no body` });
  }
  return body;
}
