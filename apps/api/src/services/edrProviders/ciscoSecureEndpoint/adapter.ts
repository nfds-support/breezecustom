import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  EdrProviderRequestError,
  type EdrAdapterContext,
  type EdrDetectionPage,
  type EdrProviderAdapter,
  type EdrTestResult,
  type VendorEdrTenant,
  type VendorEdrTenantRef,
} from '../types';
import {
  CISCO_HOST_ALLOWLIST,
  CISCO_REGIONS,
  CiscoSecureEndpointClient,
  type CiscoCustomer,
  type CiscoDevice,
  type CiscoRegion,
} from './client';
import { deviceId, toDetections, toVendorEndpoint } from './normalize';

const credentialsSchema = z.object({
  clientId: z.string().trim().min(8).max(200),
  clientSecret: z.string().trim().min(8).max(512),
  region: z.enum(CISCO_REGIONS),
}).strict();

const DAY_MS = 86_400_000;
const OVERLAP_MS = 5 * 60_000;
const FIRST_SYNC_LOOKBACK_DAYS = 1;
const isReq = (e: unknown): e is EdrProviderRequestError => e instanceof EdrProviderRequestError;

interface CiscoCursor { v: 1; windowEnd?: string }

function parseCursor(raw: string | null): CiscoCursor {
  if (!raw) return { v: 1 };
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (!p || typeof p !== 'object' || p.v !== 1) return { v: 1 };
    const windowEnd = typeof p.windowEnd === 'string' && !Number.isNaN(Date.parse(p.windowEnd)) ? p.windowEnd : undefined;
    return { v: 1, windowEnd };
  } catch {
    return { v: 1 };
  }
}

function windowFrom(cursor: CiscoCursor, now: Date): Date {
  const floor = now.getTime() - FIRST_SYNC_LOOKBACK_DAYS * DAY_MS;
  if (!cursor.windowEnd) return new Date(floor);
  return new Date(Math.max(Date.parse(cursor.windowEnd) - OVERLAP_MS, floor));
}

function regionOf(ctx: EdrAdapterContext, credsRegion: CiscoRegion): CiscoRegion {
  if (ctx.region === 'us' || ctx.region === 'eu' || ctx.region === 'apjc') return ctx.region;
  return credsRegion;
}

function clientFor(ctx: EdrAdapterContext): Promise<CiscoSecureEndpointClient> {
  const cached = ctx.runCache.get('cisco:client');
  if (cached) return cached as Promise<CiscoSecureEndpointClient>;
  const parsed = credentialsSchema.safeParse(ctx.creds);
  if (!parsed.success) {
    return Promise.reject(new EdrProviderRequestError('Cisco Secure Endpoint credentials are invalid', {
      code: 'config', reauth: false, scope: 'connection',
    }));
  }
  const client = new CiscoSecureEndpointClient({
    creds: { ...parsed.data, region: regionOf(ctx, parsed.data.region) },
    fetch: ctx.fetch,
    limiter: ctx.limiter,
  });
  const p = Promise.resolve(client);
  ctx.runCache.set('cisco:client', p);
  return p;
}

function memo<T>(ctx: EdrAdapterContext, key: string, load: () => Promise<T>): Promise<T> {
  let p = ctx.runCache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    ctx.runCache.set(key, p);
  }
  return p;
}

function sha256Hex(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

function customerTenant(c: CiscoCustomer): VendorEdrTenant {
  const orgId = c.organizationIdentifier;
  return {
    vendorTenantId: orgId ?? `mssp:${c.parentOrgId}:${c.guid}`,
    name: c.name,
    parentId: c.parentOrgId === 'v1' ? null : c.parentOrgId,
    tenantType: 'mssp_customer',
    externalCode: c.guid,
    apiHost: null,
  };
}

async function discoverTenants(client: CiscoSecureEndpointClient): Promise<{
  tenants: VendorEdrTenant[];
  rootId: string;
  rootName: string;
  notes: string[];
}> {
  const notes: string[] = [];
  let orgs: Awaited<ReturnType<CiscoSecureEndpointClient['listOrganizations']>> = [];
  try {
    orgs = await client.listOrganizations();
  } catch (e) {
    if (!(isReq(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthorized'))) throw e;
    notes.push('organizations: v3 list unavailable, using v1 MSSP or computers');
  }

  const customers: CiscoCustomer[] = [];
  const parentIds = new Set<string>();
  for (const org of orgs) {
    const listed = await client.listMsspCustomers(org.organizationIdentifier);
    if (listed && listed.length > 0) {
      parentIds.add(org.organizationIdentifier);
      customers.push(...listed);
    }
  }
  if (customers.length === 0) {
    const v1 = await client.listV1MsspCustomers();
    if (v1 && v1.length > 0) customers.push(...v1);
  }

  if (customers.length > 0) {
    const childOrgs = orgs.filter((o) => !parentIds.has(o.organizationIdentifier));
    if (childOrgs.length > 0) {
      return {
        tenants: childOrgs.map((o) => ({
          vendorTenantId: o.organizationIdentifier,
          name: o.name,
          parentId: [...parentIds][0] ?? null,
          tenantType: 'organization',
          externalCode: null,
          apiHost: null,
        })),
        rootId: [...parentIds][0] ?? sha256Hex(childOrgs.map((o) => o.organizationIdentifier).sort().join(',')).slice(0, 32),
        rootName: orgs.find((o) => parentIds.has(o.organizationIdentifier))?.name ?? 'Cisco Secure Endpoint MSSP',
        notes,
      };
    }
    return {
      tenants: customers.map(customerTenant),
      rootId: customers[0]!.parentOrgId === 'v1'
        ? sha256Hex(customers.map((c) => c.guid).sort().join(',')).slice(0, 32)
        : customers[0]!.parentOrgId,
      rootName: orgs.find((o) => parentIds.has(o.organizationIdentifier))?.name ?? 'Cisco Secure Endpoint MSSP',
      notes,
    };
  }

  if (orgs.length > 0) {
    return {
      tenants: orgs.map((o) => ({
        vendorTenantId: o.organizationIdentifier,
        name: o.name,
        parentId: null,
        tenantType: 'organization',
        externalCode: null,
        apiHost: null,
      })),
      rootId: orgs.length === 1
        ? orgs[0]!.organizationIdentifier
        : sha256Hex(orgs.map((o) => o.organizationIdentifier).sort().join(',')).slice(0, 32),
      rootName: orgs.length === 1 ? orgs[0]!.name : 'Cisco Secure Endpoint',
      notes,
    };
  }

  const computers = await client.listComputers();
  notes.push('organizations: no v3 organizations; inventory uses the console computer list');
  return {
    tenants: [{
      vendorTenantId: 'console',
      name: 'Cisco Secure Endpoint',
      parentId: null,
      tenantType: 'organization',
      externalCode: null,
      apiHost: null,
    }],
    rootId: `console:${sha256Hex(String(computers.length)).slice(0, 16)}`,
    rootName: 'Cisco Secure Endpoint',
    notes,
  };
}

async function loadDevices(
  client: CiscoSecureEndpointClient,
  tenant: VendorEdrTenantRef,
  tenants: VendorEdrTenant[],
): Promise<CiscoDevice[]> {
  if (tenant.vendorTenantId.startsWith('mssp:')) {
    throw new EdrProviderRequestError(
      'This MSSP customer has no organization identifier, so inventory cannot be attributed',
      { code: 'unattributed_tenant', reauth: false, scope: 'tenant' },
    );
  }
  if (tenant.vendorTenantId === 'console') return client.listComputers();
  try {
    return await client.listDevices(tenant.vendorTenantId);
  } catch (e) {
    const onlyThisOrg = tenants.length === 1 && tenants[0]?.vendorTenantId === tenant.vendorTenantId;
    if (onlyThisOrg && isReq(e) && (e.code === 'not_found' || e.code === 'forbidden')) {
      return client.listComputers();
    }
    throw e;
  }
}

export const ciscoSecureEndpointAdapter: EdrProviderAdapter = {
  key: 'cisco_secure_endpoint',
  label: 'Cisco Secure Endpoint',
  credentialsSchema,
  credentialFields: [
    { name: 'clientId', label: 'API client ID', secret: false, required: true },
    { name: 'clientSecret', label: 'API client secret or API key', secret: true, required: true },
    { name: 'region', label: 'Region (us, eu, or apjc)', secret: false, required: true },
  ],
  baseUrlPolicy: null,
  hostAllowlist: CISCO_HOST_ALLOWLIST,
  capabilities: {
    tenantModel: 'partner',
    perTenantHost: false,
    detectionDelivery: 'poll',
    detectionStatusModel: 'delta_with_updates',
    actions: [],
    endpointIdentifiers: ['hostname', 'fqdn', 'mac'],
    installer: 'none',
    requestBudget: { perMinute: 30 },
    defaultIntervals: { detectionsMinutes: 15, inventoryMinutes: 60 },
    maxActionTargets: 1,
    firstSyncLookbackDays: FIRST_SYNC_LOOKBACK_DAYS,
    tenantFetchConcurrency: 1,
  },

  async testConnection(ctx): Promise<EdrTestResult> {
    try {
      const client = await clientFor(ctx);
      await client.authenticate();
      const discovered = await discoverTenants(client);
      if (discovered.tenants.length === 0) {
        return { ok: false, reauth: false, error: 'Cisco Secure Endpoint returned no organizations or customers' };
      }
      const notes = [...discovered.notes];
      if (client.mode === 'basic') notes.push('auth: AMP console client id and API key');
      if (client.mode === 'oauth') notes.push('auth: XDR or Secure Client API client');
      return {
        ok: true,
        rootId: discovered.rootId,
        rootName: discovered.rootName,
        rootType: discovered.tenants.some((t) => t.tenantType === 'mssp_customer' || t.parentId) ? 'mssp' : 'organization',
        tenantCount: discovered.tenants.length,
        capabilityNotes: notes,
      };
    } catch (e) {
      if (isReq(e)) return { ok: false, error: e.message, reauth: e.reauth };
      throw e;
    }
  },

  async listTenants(ctx): Promise<VendorEdrTenant[]> {
    const client = await clientFor(ctx);
    return (await memo(ctx, 'cisco:tenants', () => discoverTenants(client))).tenants;
  },

  async listEndpoints(ctx, tenant) {
    const client = await clientFor(ctx);
    const tenants = (await memo(ctx, 'cisco:tenants', () => discoverTenants(client))).tenants;
    const devices = await memo(ctx, `cisco:devices:${tenant.vendorTenantId}`, () => loadDevices(client, tenant, tenants));
    return devices.map((d) => toVendorEndpoint(d, tenant.vendorTenantId)).filter((e): e is NonNullable<typeof e> => e !== null);
  },

  async countEndpoints(ctx, tenant) {
    return (await this.listEndpoints(ctx, tenant)).length;
  },

  async listDetections(ctx, tenant, cursorRaw, now): Promise<EdrDetectionPage> {
    const client = await clientFor(ctx);
    const cursor = parseCursor(cursorRaw);
    const from = windowFrom(cursor, now);
    const tenants = (await memo(ctx, 'cisco:tenants', () => discoverTenants(client))).tenants;
    const devices = await memo(ctx, `cisco:devices:${tenant.vendorTenantId}`, () => loadDevices(client, tenant, tenants));
    const connectorIds = new Set<string>();
    for (const d of devices) {
      const id = deviceId(d);
      if (id) connectorIds.add(id);
      if (d.connector_guid) connectorIds.add(d.connector_guid);
    }
    const events = await memo(ctx, `cisco:events:${from.toISOString()}`, () => client.listEvents(from));
    return {
      detections: toDetections(events, tenant.vendorTenantId, connectorIds),
      cursor: JSON.stringify({ v: 1, windowEnd: now.toISOString() }),
      warnings: [],
    };
  },
};
