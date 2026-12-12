/**
 * Sage Accounting provider. Follows the Xero shape: tenant selection, settings
 * pickers, and the full AccountingProvider capability set. Sage stays dark
 * until SAGE_CLIENT_ID, SAGE_CLIENT_SECRET, and SAGE_REDIRECT_URI are set.
 *
 * The OAuth callback returns a code and a country, not a numeric realm, so
 * business selection uses GET /businesses. Tokens are stored only after that
 * list succeeds in the tenant-selection callback.
 *
 * Sage's public docs read for this provider do not describe webhooks.
 * verifyWebhook always returns false. Payment pull uses the 15-minute sweep.
 */
import { sageOAuthConfig } from '../../config/env';
import { AccountingProviderError } from './accountingProviderError';
import type { AccountingConnection, AccountingEnvironment } from './accountingConnectionService';
import {
  confirmSageBusiness, decodeSageAuthEventId, listSageBusinesses, requestSageTokens, requireSageBody,
  sageApiGet, SAGE_API_BASE, SAGE_AUTHORIZE_URL, SAGE_RATE_LIMIT, SAGE_SCOPE, type SageCallContext,
} from './sageHttp';
import { getSageContact, listSageContacts, upsertSageContact } from './sageContacts';
import { getSageItem, listSageItems, upsertSageItem } from './sageItems';
import { findPushedSageInvoice, pushSageInvoice, sageInvoicePreflight, voidSageInvoice } from './sageInvoices';
import {
  createSagePayment, deleteSagePayment, embedSagePaymentMarker, extractSagePaymentMarker,
  readSagePaymentChanges, sagePaymentPreflight, SAGE_PAYMENT_REF_MAX,
} from './sagePayments';
import { postSageFeeEntry } from './sageFeeEntries';
import type {
  AccountingCustomerPayload, AccountingDeletePaymentPayload, AccountingEntityMapping, AccountingFeeEntryHooks,
  AccountingFeeEntryPayload, AccountingInvoiceLineMapping, AccountingInvoicePayload, AccountingInvoicePreflightRefusal,
  AccountingItemPayload, AccountingPaymentPayload, AccountingProvider, AccountingVoidInvoicePayload, ChangeSet,
  ConnectionTokens, InvoicePushResult, InvoiceVoidResult, PaymentDeleteResult, ProviderSettingsOption,
  ProviderSettingsOptions, ProviderTenantSelection, RealmSettings, RemoteCustomer, RemoteIncomeAccount, RemoteItem, RemoteRef,
} from './types';

interface SageFinancialSettings {
  base_currency?: { id?: string };
  multi_currency_enabled?: boolean;
}
interface SageLedgerAccount {
  id?: string; displayed_as?: string; name?: string; display_name?: string; nominal_code?: string;
  ledger_account_type?: { id?: string; displayed_as?: string };
}
interface SageTaxRate { id?: string; name?: string; displayed_as?: string; percentage?: number }
interface SageBankAccount { id?: string; displayed_as?: string; account_name?: string }

function callContext(conn: AccountingConnection, timeoutMs?: number): SageCallContext {
  if (!conn.realmId || !conn.accessToken) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'call context', message: 'Sage connection is missing a business id or access token' });
  }
  return { connectionId: conn.id, businessId: conn.realmId, accessToken: conn.accessToken, rate: SAGE_RATE_LIMIT, timeoutMs };
}

function currency(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

export class SageProvider implements AccountingProvider {
  readonly provider = 'sage' as const;
  readonly displayName = 'Sage';
  readonly capabilities = {
    connect: true, mapping: true, customerImport: true, invoicePush: true, paymentPull: true, paymentPush: true,
  } as const;
  readonly limits = { paymentRefMax: SAGE_PAYMENT_REF_MAX, rate: SAGE_RATE_LIMIT };
  readonly paymentMarker = { embed: embedSagePaymentMarker, extract: extractSagePaymentMarker };

  readonly tenantSelection: ProviderTenantSelection = {
    connectableTenantType: 'BUSINESS',
    authEventIdOf: (accessToken) => decodeSageAuthEventId(accessToken),
    listGrantTenants: async (accessToken) => {
      const tenants = await listSageBusinesses(accessToken);
      const confirmed = [];
      for (const tenant of tenants) {
        await confirmSageBusiness(accessToken, tenant.tenantId);
        confirmed.push(tenant);
      }
      return confirmed;
    },
    listAllTenants: (accessToken) => listSageBusinesses(accessToken),
    // Sage publishes no per-business connection to delete. Revoking the refresh
    // token would drop every business this user authorised, which the interface forbids.
    removeTenantConnection: async () => {},
  };

  connectEnvironment(): AccountingEnvironment {
    return 'production';
  }

  configError(): string | null {
    const { clientId, clientSecret, redirectUri } = sageOAuthConfig();
    return clientId && clientSecret && redirectUri ? null : 'Sage OAuth is not configured on this instance';
  }

  buildAuthUrl(state: string): string {
    const { clientId, redirectUri } = sageOAuthConfig();
    const url = new URL(SAGE_AUTHORIZE_URL);
    url.searchParams.set('filter', 'apiv3.1');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', SAGE_SCOPE);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string, _realmId: string): Promise<ConnectionTokens> {
    const tokens = await requestSageTokens({ grantType: 'authorization_code', code });
    // Confirm the grant can read businesses before the callback stores tokens.
    await listSageBusinesses(tokens.accessToken);
    return tokens;
  }

  async refresh(refreshToken: string): Promise<ConnectionTokens> {
    return requestSageTokens({ grantType: 'refresh_token', refreshToken });
  }

  async fetchRealmSettings(conn: AccountingConnection): Promise<RealmSettings> {
    const ctx = callContext(conn, 8_000);
    await confirmSageBusiness(conn.accessToken!, conn.realmId!);
    const settings = requireSageBody(await sageApiGet<SageFinancialSettings>(ctx, 'financial_settings', 'Sage financial settings'), 'Sage financial settings');
    return {
      homeCurrency: currency(settings.base_currency?.id),
      multiCurrencyEnabled: typeof settings.multi_currency_enabled === 'boolean' ? settings.multi_currency_enabled : null,
    };
  }

  async listSettingsOptions(conn: AccountingConnection): Promise<ProviderSettingsOptions> {
    const ctx = callContext(conn);
    const business = await confirmSageBusiness(conn.accessToken!, conn.realmId!);
    const accounts = await sageApiGet<{ $items?: SageLedgerAccount[] }>(ctx, 'ledger_accounts?visible_in=sales&items_per_page=200&attributes=all', 'Sage ledger account list');
    const taxes = await sageApiGet<{ $items?: SageTaxRate[] }>(ctx, 'tax_rates?items_per_page=200&attributes=all', 'Sage tax rate list');
    const banks = await sageApiGet<{ $items?: SageBankAccount[] }>(ctx, 'bank_accounts?items_per_page=200&attributes=all', 'Sage bank account list');
    return {
      organisation: { name: business.name, isDemoCompany: business.isDemo },
      incomeAccounts: (accounts.$items ?? []).filter((row) => row.id).map((row): ProviderSettingsOption => ({
        ref: row.id as string,
        label: row.displayed_as || row.display_name || row.name || (row.id as string),
        detail: row.nominal_code ?? row.ledger_account_type?.displayed_as ?? null,
      })),
      taxRates: (taxes.$items ?? []).filter((row) => row.id).map((row): ProviderSettingsOption => ({
        ref: row.id as string,
        label: row.name || row.displayed_as || (row.id as string),
        detail: typeof row.percentage === 'number' ? `${row.percentage}%` : null,
      })),
      bankAccounts: (banks.$items ?? []).filter((row) => row.id).map((row): ProviderSettingsOption => ({
        ref: row.id as string,
        label: row.displayed_as || row.account_name || (row.id as string),
        detail: null,
      })),
    };
  }

  async listRemoteCustomers(conn: AccountingConnection, query?: string): Promise<RemoteCustomer[]> {
    return listSageContacts(callContext(conn), query);
  }
  async getRemoteCustomer(conn: AccountingConnection, id: string): Promise<RemoteCustomer | null> {
    return getSageContact(callContext(conn), id);
  }
  async upsertCustomer(conn: AccountingConnection, customer: AccountingCustomerPayload, mapping: AccountingEntityMapping | null): Promise<RemoteRef> {
    return upsertSageContact(callContext(conn), customer, mapping);
  }
  async listRemoteItems(conn: AccountingConnection, query?: string): Promise<RemoteItem[]> {
    return listSageItems(callContext(conn), query);
  }
  async getRemoteItem(conn: AccountingConnection, id: string): Promise<RemoteItem | null> {
    return getSageItem(callContext(conn), id);
  }
  async listRemoteIncomeAccounts(conn: AccountingConnection): Promise<RemoteIncomeAccount[]> {
    const options = await this.listSettingsOptions(conn);
    return options.incomeAccounts.map((row) => ({ id: row.ref, displayName: row.label, accountType: row.detail ?? 'sales' }));
  }
  async upsertItem(conn: AccountingConnection, item: AccountingItemPayload, mapping: AccountingEntityMapping | null): Promise<RemoteRef> {
    return upsertSageItem(callContext(conn), item, mapping, { taxCodeRef: conn.defaultTaxCodeRef, exemptTaxCodeRef: conn.defaultExemptTaxCodeRef });
  }
  invoicePushPreflight(conn: AccountingConnection, invoice: Pick<AccountingInvoicePayload, 'currencyCode' | 'taxTotal' | 'lines'>): AccountingInvoicePreflightRefusal | null {
    return sageInvoicePreflight(conn, invoice);
  }
  async pushInvoice(conn: AccountingConnection, invoice: AccountingInvoicePayload, lineMappings: readonly AccountingInvoiceLineMapping[]): Promise<InvoicePushResult> {
    return pushSageInvoice(callContext(conn), conn, invoice, lineMappings);
  }
  async voidInvoice(conn: AccountingConnection, _invoice: AccountingVoidInvoicePayload, mapping: AccountingEntityMapping): Promise<InvoiceVoidResult> {
    return voidSageInvoice(callContext(conn), mapping.remoteEntityId);
  }
  async findRemoteInvoice(conn: AccountingConnection, invoiceId: string): Promise<{ id: string; remoteVersion?: string } | null> {
    return findPushedSageInvoice(callContext(conn), invoiceId);
  }
  async reconcileChanges(conn: AccountingConnection, since: Date | null): Promise<ChangeSet> {
    return readSagePaymentChanges(callContext(conn), conn, since);
  }
  verifyWebhook(_signatureHeader: string, _rawBody: string, _verifierToken: string): boolean {
    return false;
  }
  paymentPushPreflight(conn: AccountingConnection): string | null {
    return sagePaymentPreflight(conn);
  }
  async createPayment(conn: AccountingConnection, payment: AccountingPaymentPayload): Promise<RemoteRef> {
    return createSagePayment(callContext(conn), conn, payment, this.paymentMarker.embed(payment.reference, payment.marker));
  }
  async postFeeEntry(conn: AccountingConnection, entry: AccountingFeeEntryPayload, hooks: AccountingFeeEntryHooks = {}): Promise<RemoteRef> {
    return postSageFeeEntry(callContext(conn), entry, hooks);
  }
  async deletePayment(conn: AccountingConnection, payment: AccountingDeletePaymentPayload): Promise<PaymentDeleteResult> {
    return deleteSagePayment(callContext(conn), payment.remotePaymentId);
  }
}

export const sageProvider = new SageProvider();
export { SAGE_API_BASE };
