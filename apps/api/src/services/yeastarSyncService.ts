import { and, eq, sql } from 'drizzle-orm';
import { db, runOutsideDbContext, withSystemDbAccessContext } from '../db';
import { organizationExternalLinks, yeastarIntegrations, yeastarPbxs } from '../db/schema';
import { decryptForColumn, encryptSecret } from './secretCrypto';
import { YeastarApiError, YeastarPartnerClient, YeastarPbxClient } from './yeastarClient';
import { normalizePbxFqdn, suggestOrgId } from './yeastarFqdn';
import { loadMappableOrgs } from './mappableOrgs';

const CLIENT_ID_COLUMN = 'client_id_encrypted';
const CLIENT_SECRET_COLUMN = 'client_secret_encrypted';
const OPENAPI_ID_COLUMN = 'openapi_client_id_encrypted';
const OPENAPI_SECRET_COLUMN = 'openapi_client_secret_encrypted';

type IntegrationSecretColumn = typeof CLIENT_ID_COLUMN | typeof CLIENT_SECRET_COLUMN;
type PbxSecretColumn = typeof OPENAPI_ID_COLUMN | typeof OPENAPI_SECRET_COLUMN;

export function sealYeastarSecret(table: 'yeastar_integrations' | 'yeastar_pbxs', column: IntegrationSecretColumn | PbxSecretColumn, plaintext: string): string {
  const sealed = encryptSecret(plaintext, { aad: `${table}.${column}` });
  if (!sealed) throw new Error('Yeastar credential could not be encrypted');
  return sealed;
}

export function openYeastarPartnerCredentials(row: {
  clientIdEncrypted: string;
  clientSecretEncrypted: string;
}): { clientId: string; clientSecret: string } {
  const clientId = decryptForColumn('yeastar_integrations', CLIENT_ID_COLUMN, row.clientIdEncrypted);
  const clientSecret = decryptForColumn('yeastar_integrations', CLIENT_SECRET_COLUMN, row.clientSecretEncrypted);
  if (!clientId || !clientSecret) throw new Error('Yeastar credentials could not be decrypted');
  return { clientId, clientSecret };
}

function openPbxCredentials(row: {
  fqdn: string;
  openapiClientIdEncrypted: string | null;
  openapiClientSecretEncrypted: string | null;
}): { fqdn: string; clientId: string; clientSecret: string } | null {
  if (!row.openapiClientIdEncrypted || !row.openapiClientSecretEncrypted) return null;
  const clientId = decryptForColumn('yeastar_pbxs', OPENAPI_ID_COLUMN, row.openapiClientIdEncrypted);
  const clientSecret = decryptForColumn('yeastar_pbxs', OPENAPI_SECRET_COLUMN, row.openapiClientSecretEncrypted);
  if (!clientId || !clientSecret) throw new Error('Yeastar PBX credentials could not be decrypted');
  return { fqdn: row.fqdn, clientId, clientSecret };
}

export async function syncYeastarIntegration(
  integrationId: string,
  fetchImpl?: ConstructorParameters<typeof YeastarPartnerClient>[1],
): Promise<{ pbxs: number; inventories: number }> {
  const integration = await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
    const [row] = await db.select().from(yeastarIntegrations).where(eq(yeastarIntegrations.id, integrationId)).limit(1);
    return row ?? null;
  }, 'yeastarSync.load'));
  if (!integration || !integration.isActive) throw new Error('Yeastar integration is not active');

  const client = new YeastarPartnerClient(openYeastarPartnerCredentials(integration), fetchImpl);
  try {
    const discovered = await runOutsideDbContext(() => client.listCloudPbxs());
    await runOutsideDbContext(() => withSystemDbAccessContext(
      () => upsertPbxs(integration, discovered),
      'yeastarSync.pbxs',
    ));

    const mapped = await runOutsideDbContext(() => withSystemDbAccessContext(async () => (
      db.select().from(yeastarPbxs).where(and(
        eq(yeastarPbxs.integrationId, integration.id),
        eq(yeastarPbxs.ignored, false),
        sql`${yeastarPbxs.orgId} IS NOT NULL`,
      ))
    ), 'yeastarSync.mapped'));

    let inventories = 0;
    let firstInventoryError: string | null = null;
    for (const pbx of mapped) {
      const creds = openPbxCredentials(pbx);
      if (!creds) continue;
      try {
        const inventory = await runOutsideDbContext(() => new YeastarPbxClient(creds, fetchImpl).inventory());
        await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
          await db.update(yeastarPbxs).set({
            deviceName: inventory.deviceName,
            serial: inventory.serial ?? pbx.serial,
            firmwareVersion: inventory.firmwareVersion,
            extensionCount: inventory.extensionCount,
            trunkCount: inventory.trunkCount,
            inboundRouteCount: inventory.inboundRouteCount,
            updatedAt: new Date(),
          }).where(eq(yeastarPbxs.id, pbx.id));
        }, 'yeastarSync.inventory'));
        inventories += 1;
      } catch (err) {
        firstInventoryError ??= err instanceof YeastarApiError ? err.message : 'Yeastar PBX inventory failed';
      }
    }

    await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
      await db.update(yeastarIntegrations).set({
        lastSyncAt: new Date(),
        lastSyncStatus: firstInventoryError ? 'failed' : 'success',
        lastSyncError: firstInventoryError,
        updatedAt: new Date(),
      }).where(eq(yeastarIntegrations.id, integration.id));
    }, 'yeastarSync.success'));
    if (firstInventoryError) throw new YeastarApiError('inventory_failed', firstInventoryError);
    return { pbxs: discovered.length, inventories };
  } catch (err) {
    if (!(err instanceof YeastarApiError && err.status === 'inventory_failed')) {
      const message = err instanceof YeastarApiError ? err.message : 'Yeastar sync failed';
      await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
        await db.update(yeastarIntegrations).set({
          lastSyncAt: new Date(),
          lastSyncStatus: 'failed',
          lastSyncError: message,
          updatedAt: new Date(),
        }).where(eq(yeastarIntegrations.id, integration.id));
      }, 'yeastarSync.failure'));
    }
    throw err;
  }
}

async function upsertPbxs(
  integration: typeof yeastarIntegrations.$inferSelect,
  rows: readonly {
    fqdn: string;
    productNo: string | null;
    name: string | null;
    customerLabel: string | null;
    planName: string | null;
    planStatus: string | null;
  }[],
): Promise<void> {
  const now = new Date();
  for (const row of rows) {
    await db.insert(yeastarPbxs).values({
      integrationId: integration.id,
      partnerId: integration.partnerId,
      fqdn: row.fqdn,
      productNo: row.productNo,
      name: row.name,
      customerLabel: row.customerLabel,
      planName: row.planName,
      planStatus: row.planStatus,
      lastSeenAt: now,
    }).onConflictDoUpdate({
      target: [yeastarPbxs.integrationId, yeastarPbxs.fqdn],
      set: {
        productNo: row.productNo,
        name: row.name,
        customerLabel: row.customerLabel,
        planName: row.planName,
        planStatus: row.planStatus,
        lastSeenAt: now,
        updatedAt: now,
      },
    });
  }
}

export class YeastarMapRefusedError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) {
    super(message);
    this.name = 'YeastarMapRefusedError';
  }
}

export async function mapYeastarPbx(input: {
  partnerId: string;
  fqdn: string;
  orgId: string | null;
  ignored: boolean;
  userId: string | null;
}): Promise<void> {
  const fqdn = normalizePbxFqdn(input.fqdn);
  if (!fqdn) throw new YeastarMapRefusedError('PBX host is not a public hostname', 400);
  const [integration] = await db.select().from(yeastarIntegrations).where(and(
    eq(yeastarIntegrations.partnerId, input.partnerId),
    eq(yeastarIntegrations.isActive, true),
  )).limit(1);
  if (!integration) throw new YeastarMapRefusedError('Yeastar is not connected', 404);

  const [pbx] = await db.select().from(yeastarPbxs).where(and(
    eq(yeastarPbxs.integrationId, integration.id),
    eq(yeastarPbxs.fqdn, fqdn),
  )).limit(1);
  if (!pbx) throw new YeastarMapRefusedError('Hosted PBX was not found', 404);

  if (input.orgId) {
    const orgs = await loadMappableOrgs(db, input.partnerId);
    if (!orgs.some((org) => org.id === input.orgId)) {
      throw new YeastarMapRefusedError('Organization cannot be mapped', 400);
    }
  }

  const orgId = input.ignored ? null : input.orgId;
  await db.update(yeastarPbxs).set({
    orgId,
    ignored: input.ignored,
    updatedAt: new Date(),
  }).where(eq(yeastarPbxs.id, pbx.id));

  if (pbx.orgId && pbx.orgId !== orgId) {
    await db.delete(organizationExternalLinks).where(and(
      eq(organizationExternalLinks.partnerId, input.partnerId),
      eq(organizationExternalLinks.system, 'yeastar'),
      eq(organizationExternalLinks.externalId, pbx.fqdn),
    ));
  }

  if (orgId) {
    await db.insert(organizationExternalLinks).values({
      orgId,
      partnerId: input.partnerId,
      system: 'yeastar',
      externalId: pbx.fqdn,
      label: pbx.customerLabel ?? pbx.fqdn,
      createdBy: input.userId,
    }).onConflictDoUpdate({
      target: [organizationExternalLinks.partnerId, organizationExternalLinks.system, organizationExternalLinks.externalId],
      set: { orgId, label: pbx.customerLabel ?? pbx.fqdn, updatedAt: new Date() },
    });
  }
}

export async function addYeastarPbx(input: { partnerId: string; fqdn: string }): Promise<void> {
  const fqdn = normalizePbxFqdn(input.fqdn);
  if (!fqdn) throw new YeastarMapRefusedError('PBX host is not a public hostname', 400);
  const [integration] = await db.select().from(yeastarIntegrations).where(and(
    eq(yeastarIntegrations.partnerId, input.partnerId),
    eq(yeastarIntegrations.isActive, true),
  )).limit(1);
  if (!integration) throw new YeastarMapRefusedError('Yeastar is not connected', 404);
  await db.insert(yeastarPbxs).values({
    integrationId: integration.id,
    partnerId: integration.partnerId,
    fqdn,
    lastSeenAt: new Date(),
  }).onConflictDoNothing();
}

export async function saveYeastarPbxCredentials(input: {
  partnerId: string;
  fqdn: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<void> {
  const fqdn = normalizePbxFqdn(input.fqdn);
  if (!fqdn) throw new YeastarMapRefusedError('PBX host is not a public hostname', 400);
  const [integration] = await db.select().from(yeastarIntegrations).where(and(
    eq(yeastarIntegrations.partnerId, input.partnerId),
    eq(yeastarIntegrations.isActive, true),
  )).limit(1);
  if (!integration) throw new YeastarMapRefusedError('Yeastar is not connected', 404);
  const [pbx] = await db.select().from(yeastarPbxs).where(and(
    eq(yeastarPbxs.integrationId, integration.id),
    eq(yeastarPbxs.fqdn, fqdn),
  )).limit(1);
  if (!pbx) throw new YeastarMapRefusedError('Hosted PBX was not found', 404);
  if (!pbx.orgId || pbx.ignored) throw new YeastarMapRefusedError('Map the hosted PBX before saving its OpenAPI credentials', 400);
  if (!input.clientId && !input.clientSecret && !pbx.openapiClientIdEncrypted) {
    throw new YeastarMapRefusedError('PBX Client ID and Client Secret are required', 400);
  }
  const clientId = input.clientId
    ? sealYeastarSecret('yeastar_pbxs', OPENAPI_ID_COLUMN, input.clientId)
    : pbx.openapiClientIdEncrypted;
  const clientSecret = input.clientSecret
    ? sealYeastarSecret('yeastar_pbxs', OPENAPI_SECRET_COLUMN, input.clientSecret)
    : pbx.openapiClientSecretEncrypted;
  if (!clientId || !clientSecret) throw new YeastarMapRefusedError('PBX Client ID and Client Secret are required', 400);
  await db.update(yeastarPbxs).set({
    openapiClientIdEncrypted: clientId,
    openapiClientSecretEncrypted: clientSecret,
    updatedAt: new Date(),
  }).where(eq(yeastarPbxs.id, pbx.id));
}

export async function loadYeastarOverview(partnerId: string) {
  const [integration] = await db.select({
    id: yeastarIntegrations.id,
    isActive: yeastarIntegrations.isActive,
    lastSyncAt: yeastarIntegrations.lastSyncAt,
    lastSyncStatus: yeastarIntegrations.lastSyncStatus,
    lastSyncError: yeastarIntegrations.lastSyncError,
    hasClientId: sql<boolean>`(${yeastarIntegrations.clientIdEncrypted} <> '')`,
    hasClientSecret: sql<boolean>`(${yeastarIntegrations.clientSecretEncrypted} <> '')`,
  }).from(yeastarIntegrations).where(eq(yeastarIntegrations.partnerId, partnerId)).limit(1);

  if (!integration) return { integration: null, pbxs: [], orgs: [] };

  const orgs = await loadMappableOrgs(db, partnerId);
  const pbxs = await db.select({
    fqdn: yeastarPbxs.fqdn,
    productNo: yeastarPbxs.productNo,
    name: yeastarPbxs.name,
    customerLabel: yeastarPbxs.customerLabel,
    planName: yeastarPbxs.planName,
    planStatus: yeastarPbxs.planStatus,
    orgId: yeastarPbxs.orgId,
    ignored: yeastarPbxs.ignored,
    deviceName: yeastarPbxs.deviceName,
    serial: yeastarPbxs.serial,
    firmwareVersion: yeastarPbxs.firmwareVersion,
    extensionCount: yeastarPbxs.extensionCount,
    trunkCount: yeastarPbxs.trunkCount,
    inboundRouteCount: yeastarPbxs.inboundRouteCount,
    hasOpenapiClientId: sql<boolean>`(${yeastarPbxs.openapiClientIdEncrypted} IS NOT NULL AND ${yeastarPbxs.openapiClientIdEncrypted} <> '')`,
    hasOpenapiClientSecret: sql<boolean>`(${yeastarPbxs.openapiClientSecretEncrypted} IS NOT NULL AND ${yeastarPbxs.openapiClientSecretEncrypted} <> '')`,
  }).from(yeastarPbxs).where(eq(yeastarPbxs.integrationId, integration.id));
  const orgName = new Map(orgs.map((org) => [org.id, org.name]));

  return {
    integration,
    orgs: orgs.map((org) => ({ id: org.id, name: org.name })),
    pbxs: pbxs.map((pbx) => ({
      ...pbx,
      orgName: pbx.orgId ? orgName.get(pbx.orgId) ?? null : null,
      suggestedOrgId: pbx.orgId || pbx.ignored ? null : suggestOrgId(pbx, orgs),
    })),
  };
}

export async function saveYeastarIntegration(input: {
  partnerId: string;
  clientId?: string;
  clientSecret?: string;
  userId: string;
}): Promise<string> {
  const [existing] = await db.select().from(yeastarIntegrations).where(eq(yeastarIntegrations.partnerId, input.partnerId)).limit(1);
  if (!existing && (!input.clientId || !input.clientSecret)) {
    throw new YeastarMapRefusedError('Client ID and Client Secret are required', 400);
  }
  const clientId = input.clientId
    ? sealYeastarSecret('yeastar_integrations', CLIENT_ID_COLUMN, input.clientId)
    : existing!.clientIdEncrypted;
  const clientSecret = input.clientSecret
    ? sealYeastarSecret('yeastar_integrations', CLIENT_SECRET_COLUMN, input.clientSecret)
    : existing!.clientSecretEncrypted;
  if (existing) {
    await db.update(yeastarIntegrations).set({
      clientIdEncrypted: clientId,
      clientSecretEncrypted: clientSecret,
      isActive: true,
      updatedAt: new Date(),
    }).where(eq(yeastarIntegrations.id, existing.id));
    return existing.id;
  }
  const [created] = await db.insert(yeastarIntegrations).values({
    partnerId: input.partnerId,
    clientIdEncrypted: clientId,
    clientSecretEncrypted: clientSecret,
    createdBy: input.userId,
  }).returning({ id: yeastarIntegrations.id });
  if (!created) throw new Error('Failed to save Yeastar integration');
  return created.id;
}
