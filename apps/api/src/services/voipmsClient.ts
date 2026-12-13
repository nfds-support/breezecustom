import { safeFetch } from './urlSafety';

/** Documented REST endpoint. The host is fixed; callers cannot point this client elsewhere. */
export const VOIPMS_API_URL = 'https://voip.ms/api/v1/rest.php';
const TIMEOUT_MS = 20_000;
export const VOIPMS_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** Read methods this slice is allowed to call. Writes are not in the set. */
const READ_METHODS = new Set([
  'getSubAccounts',
  'getDIDsInfo',
  'getCDR',
  'getBalance',
]);

export class VoipmsApiError extends Error {
  constructor(readonly status: string, message: string) {
    super(message);
    this.name = 'VoipmsApiError';
  }
}

export interface VoipmsCredentials {
  apiUsername: string;
  apiPassword: string;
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

function flag(value: unknown): boolean | null {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return null;
}

export interface VoipmsSubaccountRecord {
  account: string;
  voipmsId: string | null;
  username: string | null;
  description: string | null;
}

export interface VoipmsDidRecord {
  did: string;
  description: string | null;
  billingType: string | null;
  nextBilling: string | null;
  monthlyFee: string | null;
  minuteRate: string | null;
  setupFee: string | null;
  smsAvailable: boolean | null;
  smsEnabled: boolean | null;
  cnam: boolean | null;
  e911Enabled: boolean | null;
}

export interface VoipmsCdrRecord {
  disposition: string | null;
  seconds: number;
  total: string | null;
}

export class VoipmsClient {
  constructor(
    private readonly credentials: VoipmsCredentials,
    private readonly fetchImpl: typeof safeFetch = safeFetch,
  ) {}

  async getSubAccounts(): Promise<VoipmsSubaccountRecord[]> {
    const body = await this.call('getSubAccounts', {});
    return asArray(body.accounts).flatMap((row) => {
      const account = text(row.account);
      if (!account) return [];
      return [{
        account,
        voipmsId: text(row.id),
        username: text(row.username),
        description: text(row.description),
      }];
    });
  }

  async getDids(subaccount: string): Promise<VoipmsDidRecord[]> {
    const body = await this.call('getDIDsInfo', { client: subaccount });
    if (body.status === 'no_did') return [];
    return asArray(body.dids).flatMap((row) => {
      const did = text(row.did);
      if (!did) return [];
      const billing = text(row.billing_type);
      return [{
        did,
        description: text(row.description),
        billingType: billing === '1' ? 'per_minute' : billing === '2' ? 'flat' : billing,
        nextBilling: text(row.next_billing),
        monthlyFee: text(row.monthly) ?? text(row.reseller_monthly),
        minuteRate: text(row.minute) ?? text(row.reseller_minute),
        setupFee: text(row.setup) ?? text(row.reseller_setup),
        smsAvailable: flag(row.sms_available),
        smsEnabled: flag(row.sms_enabled),
        cnam: flag(row.cnam),
        e911Enabled: flag(row.e911),
      }];
    });
  }

  /**
   * Main-account CDR for one sub-account. Documented getCDR returns `total`.
   * This client does not call getResellerCDR.
   */
  async getCdr(input: { account: string; dateFrom: string; dateTo: string }): Promise<VoipmsCdrRecord[]> {
    const body = await this.call('getCDR', {
      date_from: input.dateFrom,
      date_to: input.dateTo,
      timezone: '0',
      answered: '1',
      noanswer: '0',
      busy: '0',
      failed: '0',
      callbilling: 'billed',
      account: input.account,
    });
    if (body.status === 'no_cdr') return [];
    return asArray(body.cdr).map((row) => ({
      disposition: text(row.disposition),
      seconds: Number(text(row.seconds) ?? '0') || 0,
      total: text(row.total),
    }));
  }

  async probe(): Promise<void> {
    await this.call('getBalance', {});
  }

  private async call(method: string, params: Record<string, string>): Promise<JsonRecord> {
    if (!READ_METHODS.has(method)) {
      throw new VoipmsApiError('method_not_allowed', `VoIP.ms method ${method} is not a read used by this integration`);
    }
    const body = new URLSearchParams({
      api_username: this.credentials.apiUsername,
      api_password: this.credentials.apiPassword,
      method,
      content_type: 'json',
      ...params,
    });
    const response = await this.fetchImpl(VOIPMS_API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
      timeoutMs: TIMEOUT_MS,
      maxBytes: VOIPMS_MAX_RESPONSE_BYTES,
    });
    const raw = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new VoipmsApiError('invalid_response', 'VoIP.ms returned a response that was not JSON');
    }
    const record = asRecord(parsed);
    if (!record) throw new VoipmsApiError('invalid_response', 'VoIP.ms returned an unexpected response');
    const status = text(record.status) ?? 'invalid_response';
    if (status !== 'success' && status !== 'no_cdr' && status !== 'no_did' && status !== 'no_account') {
      throw new VoipmsApiError(status, `VoIP.ms request failed (${status})`);
    }
    return { ...record, status };
  }
}
