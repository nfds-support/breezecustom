import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { slotMock } = vi.hoisted(() => ({
  slotMock: vi.fn((_p: unknown, _s: unknown, _c: unknown, fn: () => unknown) => fn()),
}));
vi.mock('./accountingRateLimit', async (orig) => ({
  ...(await orig<typeof import('./accountingRateLimit')>()),
  withProviderCallSlot: slotMock,
}));

import { sageProvider } from './sageProvider';
import { decodeSageAuthEventId, SAGE_RATE_LIMIT } from './sageHttp';
import { embedSagePaymentMarker, extractSagePaymentMarker, SAGE_PAYMENT_REF_MAX } from './sagePayments';
import { sageContactReference } from './sageContacts';
import { sageInvoiceNote, sageInvoicePreflight } from './sageInvoices';
import type { AccountingConnection } from './accountingConnectionService';

function conn(overrides: Partial<AccountingConnection> = {}): AccountingConnection {
  return {
    id: 'c1', partnerId: 'p1', provider: 'sage',
    realmId: 'f99d7e3bdd4ae1b27610e262261e1a53', accessToken: 'at', refreshToken: 'rt',
    accessTokenExpiresAt: new Date(Date.now() + 300_000), refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
    environment: 'production', homeCurrency: 'GBP', multiCurrencyEnabled: false,
    defaultIncomeAccountRef: 'ledger-1', defaultTaxCodeRef: 'tax-1',
    defaultExemptTaxCodeRef: 'tax-0', defaultPaymentAccountRef: 'bank-1', providerConnectionRef: 'f99d7e3bdd4ae1b27610e262261e1a53',
    pushMode: 'auto', status: 'connected', createdAt: null, updatedAt: null, lastError: null,
    realmIdFingerprint: null, pullPayments: true, pushPayments: true, lastReconcileAt: null, cdcCursor: null,
    feeIncomeAccountRef: 'ledger-fee', feeIncomeItemRef: null,
    ...overrides,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function jwt(jti: string): string {
  const payload = Buffer.from(JSON.stringify({ jti })).toString('base64url');
  return `aaa.${payload}.sig`;
}

beforeEach(() => {
  process.env.SAGE_CLIENT_ID = 'sage-client';
  process.env.SAGE_CLIENT_SECRET = 'sage-secret';
  process.env.SAGE_REDIRECT_URI = 'https://breeze.example.com/api/v1/accounting/sage/callback';
});
afterEach(() => { vi.restoreAllMocks(); slotMock.mockClear(); });

describe('sageProvider identity and limits', () => {
  it('declares every capability', () => {
    expect(sageProvider.provider).toBe('sage');
    expect(sageProvider.displayName).toBe('Sage');
    expect(sageProvider.capabilities).toEqual({
      connect: true, mapping: true, customerImport: true, invoicePush: true, paymentPull: true, paymentPush: true,
    });
    expect(sageProvider.tenantSelection?.connectableTenantType).toBe('BUSINESS');
  });

  it('stays dark until the OAuth trio is set', () => {
    expect(sageProvider.configError()).toBeNull();
    delete process.env.SAGE_CLIENT_SECRET;
    expect(sageProvider.configError()).toMatch(/not configured/);
  });

  it('uses the documented authorize URL and full_access scope', () => {
    const url = new URL(sageProvider.buildAuthUrl('state-1'));
    expect(url.origin + url.pathname).toBe('https://www.sageone.com/oauth2/auth/central');
    expect(url.searchParams.get('filter')).toBe('apiv3.1');
    expect(url.searchParams.get('scope')).toBe('full_access');
    expect(url.searchParams.get('state')).toBe('state-1');
  });

  it('declares a local rate ceiling because Sage docs publish no numeric limit', () => {
    expect(sageProvider.limits.rate).toBe(SAGE_RATE_LIMIT);
    expect(sageProvider.limits.paymentRefMax).toBe(25);
    expect(SAGE_PAYMENT_REF_MAX).toBe(25);
  });

  it('connectEnvironment is production because Sage publishes one API host', () => {
    expect(sageProvider.connectEnvironment()).toBe('production');
  });

  it('does not verify a webhook: Sage public docs describe no webhook', () => {
    expect(sageProvider.verifyWebhook('sig', '{}', 'key')).toBe(false);
  });
});

describe('Sage OAuth and business confirmation', () => {
  it('reads the JWT jti as the grant identity and fails closed otherwise', () => {
    expect(decodeSageAuthEventId(jwt('b1efed5f-5aa6-46b7-bcdb-9d3968301cef'))).toBe('b1efed5f-5aa6-46b7-bcdb-9d3968301cef');
    expect(decodeSageAuthEventId('not-a-jwt')).toBeNull();
  });

  it('exchanges the code, then lists businesses before returning tokens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/token')) {
        return json({ access_token: jwt('event-1234'), refresh_token: 'refresh', expires_in: 300, refresh_token_expires_in: 2678400 });
      }
      if (url.includes('/businesses?')) {
        return json({ $items: [{ id: 'f99d7e3bdd4ae1b27610e262261e1a53', displayed_as: 'Sage Uk ltd' }], $next: null });
      }
      throw new Error(url);
    });
    const tokens = await sageProvider.exchangeCode('code-1', '');
    expect(tokens.realmId).toBe('');
    expect(tokens.refreshToken).toBe('refresh');
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/businesses?'))).toBe(true);
  });

  it('stores nothing usable when the business list fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/token')) {
        return json({ access_token: jwt('event-1234'), refresh_token: 'refresh', expires_in: 300, refresh_token_expires_in: 2678400 });
      }
      return json({ $message: 'nope' }, 401);
    });
    await expect(sageProvider.exchangeCode('code-1', '')).rejects.toMatchObject({ kind: 'reauth', provider: 'sage' });
  });

  it('reads home currency from financial settings after confirming the business', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/businesses/')) return json({ id: 'f99d7e3bdd4ae1b27610e262261e1a53', name: 'Sage Uk ltd', is_demo: false });
      if (url.includes('/financial_settings')) return json({ base_currency: { id: 'GBP' }, multi_currency_enabled: true });
      throw new Error(url);
    });
    await expect(sageProvider.fetchRealmSettings(conn())).resolves.toEqual({ homeCurrency: 'GBP', multiCurrencyEnabled: true });
  });
});

describe('Sage mapping and payment limits', () => {
  it('builds a 10-character contact reference from the organization id', () => {
    expect(sageContactReference('11111111-1111-4111-8111-111111111111')).toHaveLength(10);
  });

  it('keeps the payment marker out of the 25-character reference and does not claim a payment id', () => {
    const embedded = embedSagePaymentMarker('cheque-12345678901234567890', 'Breeze payment 11111111-1111-4111-8111-111111111111');
    expect(embedded.length).toBeLessThanOrEqual(25);
    expect(extractSagePaymentMarker(embedded)).toBeNull();
  });

  it('refuses an invoice push until sales account and tax rates are chosen', () => {
    const refusal = sageInvoicePreflight(conn({ defaultIncomeAccountRef: null, defaultTaxCodeRef: null, defaultExemptTaxCodeRef: null }), {
      currencyCode: 'GBP', taxTotal: '1.00', lines: [{ invoiceLineId: 'l1', description: 'Work', quantity: '1', unitPrice: '10.00', lineTotal: '10.00', taxable: true }],
    });
    expect(refusal?.reason).toBe('settings');
  });

  it('uses notes as the invoice adoption key', () => {
    expect(sageInvoiceNote('inv-1')).toBe('breeze:inv-1');
  });

  it('parks a payment push when no bank account is chosen', () => {
    expect(sageProvider.paymentPushPreflight?.(conn({ defaultPaymentAccountRef: null }))).toMatch(/payment account/);
    expect(sageProvider.paymentPushPreflight?.(conn())).toBeNull();
  });
});
