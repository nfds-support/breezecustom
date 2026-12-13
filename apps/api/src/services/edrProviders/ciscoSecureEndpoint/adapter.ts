import { z } from 'zod';
import { EdrProviderRequestError, type EdrProviderAdapter, type EdrTestResult } from '../types';

/**
 * Dark Cisco Secure Endpoint (AMP) adapter.
 *
 * One MSSP console is the intended tenancy: partner connection, customer
 * organizations mapped later onto Breeze orgs. This release stores the shape
 * and refuses every vendor call. testConnection, inventory, and detections
 * do not use ctx.fetch. Isolation stays off.
 */
const credentialsSchema = z.object({
  clientId: z.string().trim().min(8).max(200),
  clientSecret: z.string().trim().min(8).max(512),
  region: z.enum(['us', 'eu', 'apjc']),
}).strict();

const DARK = 'Cisco Secure Endpoint sync is not enabled in this release';

function dark(): never {
  throw new EdrProviderRequestError(DARK, { code: 'adapter_dark', reauth: false, scope: 'connection' });
}

export const ciscoSecureEndpointAdapter: EdrProviderAdapter = {
  key: 'cisco_secure_endpoint',
  label: 'Cisco Secure Endpoint',
  credentialsSchema,
  credentialFields: [
    { name: 'clientId', label: 'API client ID', secret: false, required: true },
    { name: 'clientSecret', label: 'API client secret', secret: true, required: true },
    { name: 'region', label: 'Region (us, eu, or apjc)', secret: false, required: true },
  ],
  baseUrlPolicy: null,
  hostAllowlist: [
    'api.amp.cisco.com',
    'api.eu.amp.cisco.com',
    'api.apjc.amp.cisco.com',
  ],
  capabilities: {
    tenantModel: 'partner',
    perTenantHost: false,
    detectionDelivery: 'poll',
    detectionStatusModel: 'delta_with_updates',
    actions: [],
    endpointIdentifiers: ['hostname'],
    installer: 'none',
    requestBudget: { perMinute: 30 },
    defaultIntervals: { detectionsMinutes: 15, inventoryMinutes: 60 },
    maxActionTargets: 1,
    firstSyncLookbackDays: 1,
    tenantFetchConcurrency: 1,
  },
  async testConnection(): Promise<EdrTestResult> {
    return { ok: false, reauth: false, error: DARK };
  },
  async listTenants() {
    return dark();
  },
  async listEndpoints() {
    return dark();
  },
  async listDetections() {
    return dark();
  },
};
