import { and, eq, sql } from 'drizzle-orm';
import { db, runOutsideDbContext, withSystemDbAccessContext } from '../db';
import {
  organizationExternalLinks,
  voipmsDidSnapshots,
  voipmsIntegrations,
  voipmsPeriodCharges,
  voipmsSubaccounts,
} from '../db/schema';
import { decryptForColumn, encryptSecret } from './secretCrypto';
import { VoipmsApiError, VoipmsClient } from './voipmsClient';
import { previousUtcMonth, suggestOrgId, summarizeAnsweredBilled } from './voipmsClose';
import { loadMappableOrgs } from './mappableOrgs';

const USERNAME_COLUMN = 'api_username_encrypted';
const PASSWORD_COLUMN = 'api_password_encrypted';

export function sealVoipmsSecret(column: typeof USERNAME_COLUMN | typeof PASSWORD_COLUMN, plaintext: string): string {
  const sealed = encryptSecret(plaintext, { aad: `voipms_integrations.${column}` });
  if (!sealed) throw new Error('VoIP.ms credential could not be encrypted');
  return sealed;
}

export function openVoipmsCredentials(row: {
  apiUsernameEncrypted: string;
  apiPasswordEncrypted: string;
}): { apiUsername: string; apiPassword: string } {
  const apiUsername = decryptForColumn('voipms_integrations', USERNAME_COLUMN, row.apiUsernameEncrypted);
  const apiPassword = decryptForColumn('voipms_integrations', PASSWORD_COLUMN, row.apiPasswordEncrypted);
  if (!apiUsername || !apiPassword) throw new Error('VoIP.ms credentials could not be decrypted');
  return { apiUsername, apiPassword };
}

export async function syncVoipmsIntegration(
  integrationId: string,
  fetchImpl?: ConstructorParameters<typeof VoipmsClient>[1],
): Promise<{ subaccounts: number; dids: number; charges: number }> {
  const integration = await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
    const [row] = await db.select().from(voipmsIntegrations).where(eq(voipmsIntegrations.id, integrationId)).limit(1);
    return row ?? null;
  }, 'voipmsSync.load'));
  if (!integration || !integration.isActive) throw new Error('VoIP.ms integration is not active');

  const client = new VoipmsClient(openVoipmsCredentials(integration), fetchImpl);
  try {
    const accounts = await runOutsideDbContext(() => client.getSubAccounts());
    await runOutsideDbContext(() => withSystemDbAccessContext(
      () => upsertSubaccounts(integration, accounts),
      'voipmsSync.subaccounts',
    ));

    const mapped = await runOutsideDbContext(() => withSystemDbAccessContext(async () => (
      db.select().from(voipmsSubaccounts).where(and(
        eq(voipmsSubaccounts.integrationId, integration.id),
        eq(voipmsSubaccounts.ignored, false),
        sql`${voipmsSubaccounts.orgId} IS NOT NULL`,
      ))
    ), 'voipmsSync.mapped'));

    let dids = 0;
    let charges = 0;
    const period = previousUtcMonth();
    for (const sub of mapped) {
      const didRows = await runOutsideDbContext(() => client.getDids(sub.account));
      dids += didRows.length;
      await runOutsideDbContext(() => withSystemDbAccessContext(
        () => replaceDids(integration, sub, didRows),
        'voipmsSync.dids',
      ));

      const existing = await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
        const [row] = await db.select({ id: voipmsPeriodCharges.id }).from(voipmsPeriodCharges).where(and(
          eq(voipmsPeriodCharges.subaccountId, sub.id),
          eq(voipmsPeriodCharges.periodStart, period.periodStart),
        )).limit(1);
        return row ?? null;
      }, 'voipmsSync.chargeLookup'));
      if (existing) continue;

      const calls = await runOutsideDbContext(() => client.getCdr({
        account: sub.account,
        dateFrom: period.periodStart,
        dateTo: period.periodEnd,
      }));
      const summary = summarizeAnsweredBilled(calls);
      await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
        await db.insert(voipmsPeriodCharges).values({
          integrationId: integration.id,
          partnerId: integration.partnerId,
          orgId: sub.orgId!,
          subaccountId: sub.id,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          answeredBilledSeconds: summary.answeredBilledSeconds,
          amount: summary.amount,
          amountField: summary.amountField,
          callCount: summary.callCount,
          billingStatus: summary.billingStatus,
        }).onConflictDoNothing();
      }, 'voipmsSync.charge'));
      charges += 1;
    }

    await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
      await db.update(voipmsIntegrations).set({
        lastSyncAt: new Date(),
        lastSyncStatus: 'success',
        lastSyncError: null,
        updatedAt: new Date(),
      }).where(eq(voipmsIntegrations.id, integration.id));
    }, 'voipmsSync.success'));
    return { subaccounts: accounts.length, dids, charges };
  } catch (err) {
    const message = err instanceof VoipmsApiError ? err.message : 'VoIP.ms sync failed';
    await runOutsideDbContext(() => withSystemDbAccessContext(async () => {
      await db.update(voipmsIntegrations).set({
        lastSyncAt: new Date(),
        lastSyncStatus: 'failed',
        lastSyncError: message,
        updatedAt: new Date(),
      }).where(eq(voipmsIntegrations.id, integration.id));
    }, 'voipmsSync.failure'));
    throw err;
  }
}

async function upsertSubaccounts(
  integration: typeof voipmsIntegrations.$inferSelect,
  accounts: readonly { account: string; voipmsId: string | null; username: string | null; description: string | null }[],
): Promise<void> {
  const now = new Date();
  for (const account of accounts) {
    await db.insert(voipmsSubaccounts).values({
      integrationId: integration.id,
      partnerId: integration.partnerId,
      account: account.account,
      voipmsId: account.voipmsId,
      username: account.username,
      description: account.description,
      lastSeenAt: now,
    }).onConflictDoUpdate({
      target: [voipmsSubaccounts.integrationId, voipmsSubaccounts.account],
      set: {
        voipmsId: account.voipmsId,
        username: account.username,
        description: account.description,
        lastSeenAt: now,
        updatedAt: now,
      },
    });
  }
}

async function replaceDids(
  integration: typeof voipmsIntegrations.$inferSelect,
  sub: typeof voipmsSubaccounts.$inferSelect,
  dids: readonly {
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
  }[],
): Promise<void> {
  const now = new Date();
  const seen = new Set<string>();
  for (const did of dids) {
    seen.add(did.did);
    await db.insert(voipmsDidSnapshots).values({
      integrationId: integration.id,
      partnerId: integration.partnerId,
      orgId: sub.orgId,
      subaccountId: sub.id,
      did: did.did,
      description: did.description,
      billingType: did.billingType,
      nextBilling: did.nextBilling,
      monthlyFee: did.monthlyFee,
      minuteRate: did.minuteRate,
      setupFee: did.setupFee,
      smsAvailable: did.smsAvailable,
      smsEnabled: did.smsEnabled,
      cnam: did.cnam,
      e911Enabled: did.e911Enabled,
      lastSeenAt: now,
    }).onConflictDoUpdate({
      target: [voipmsDidSnapshots.integrationId, voipmsDidSnapshots.did],
      set: {
        orgId: sub.orgId,
        subaccountId: sub.id,
        description: did.description,
        billingType: did.billingType,
        nextBilling: did.nextBilling,
        monthlyFee: did.monthlyFee,
        minuteRate: did.minuteRate,
        setupFee: did.setupFee,
        smsAvailable: did.smsAvailable,
        smsEnabled: did.smsEnabled,
        cnam: did.cnam,
        e911Enabled: did.e911Enabled,
        lastSeenAt: now,
        updatedAt: now,
      },
    });
  }
  const existing = await db.select({ id: voipmsDidSnapshots.id, did: voipmsDidSnapshots.did })
    .from(voipmsDidSnapshots)
    .where(eq(voipmsDidSnapshots.subaccountId, sub.id));
  for (const row of existing) {
    if (!seen.has(row.did)) {
      await db.delete(voipmsDidSnapshots).where(eq(voipmsDidSnapshots.id, row.id));
    }
  }
}

export class VoipmsMapRefusedError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) {
    super(message);
    this.name = 'VoipmsMapRefusedError';
  }
}

export async function mapVoipmsSubaccount(input: {
  partnerId: string;
  account: string;
  orgId: string | null;
  ignored: boolean;
  userId: string | null;
}): Promise<void> {
  const [integration] = await db.select().from(voipmsIntegrations).where(and(
    eq(voipmsIntegrations.partnerId, input.partnerId),
    eq(voipmsIntegrations.isActive, true),
  )).limit(1);
  if (!integration) throw new VoipmsMapRefusedError('VoIP.ms is not connected', 404);

  const [sub] = await db.select().from(voipmsSubaccounts).where(and(
    eq(voipmsSubaccounts.integrationId, integration.id),
    eq(voipmsSubaccounts.account, input.account),
  )).limit(1);
  if (!sub) throw new VoipmsMapRefusedError('Sub-account was not found', 404);

  if (input.orgId) {
    const orgs = await loadMappableOrgs(db, input.partnerId);
    if (!orgs.some((org) => org.id === input.orgId)) {
      throw new VoipmsMapRefusedError('Organization cannot be mapped', 400);
    }
  }

  const orgId = input.ignored ? null : input.orgId;
  await db.update(voipmsSubaccounts).set({
    orgId,
    ignored: input.ignored,
    updatedAt: new Date(),
  }).where(eq(voipmsSubaccounts.id, sub.id));

  if (sub.orgId && sub.orgId !== orgId) {
    await db.delete(organizationExternalLinks).where(and(
      eq(organizationExternalLinks.partnerId, input.partnerId),
      eq(organizationExternalLinks.system, 'voipms'),
      eq(organizationExternalLinks.externalId, sub.account),
    ));
    await db.delete(voipmsDidSnapshots).where(eq(voipmsDidSnapshots.subaccountId, sub.id));
  }

  if (orgId) {
    await db.insert(organizationExternalLinks).values({
      orgId,
      partnerId: input.partnerId,
      system: 'voipms',
      externalId: sub.account,
      label: sub.description ?? sub.account,
      createdBy: input.userId,
    }).onConflictDoUpdate({
      target: [organizationExternalLinks.partnerId, organizationExternalLinks.system, organizationExternalLinks.externalId],
      set: { orgId, label: sub.description ?? sub.account, updatedAt: new Date() },
    });
  }
}

export async function loadVoipmsOverview(partnerId: string) {
  const [integration] = await db.select({
    id: voipmsIntegrations.id,
    isActive: voipmsIntegrations.isActive,
    lastSyncAt: voipmsIntegrations.lastSyncAt,
    lastSyncStatus: voipmsIntegrations.lastSyncStatus,
    lastSyncError: voipmsIntegrations.lastSyncError,
    hasUsername: sql<boolean>`(${voipmsIntegrations.apiUsernameEncrypted} <> '')`,
    hasPassword: sql<boolean>`(${voipmsIntegrations.apiPasswordEncrypted} <> '')`,
  }).from(voipmsIntegrations).where(eq(voipmsIntegrations.partnerId, partnerId)).limit(1);

  if (!integration) return { integration: null, subaccounts: [], orgs: [] };

  const orgs = await loadMappableOrgs(db, partnerId);
  const subs = await db.select().from(voipmsSubaccounts).where(eq(voipmsSubaccounts.integrationId, integration.id));
  const dids = await db.select().from(voipmsDidSnapshots).where(eq(voipmsDidSnapshots.integrationId, integration.id));
  const charges = await db.select().from(voipmsPeriodCharges).where(eq(voipmsPeriodCharges.integrationId, integration.id));
  const orgName = new Map(orgs.map((org) => [org.id, org.name]));

  return {
    integration,
    orgs: orgs.map((org) => ({ id: org.id, name: org.name })),
    subaccounts: subs.map((sub) => {
      const subDids = dids.filter((did) => did.subaccountId === sub.id);
      const subCharges = charges
        .filter((charge) => charge.subaccountId === sub.id)
        .sort((a, b) => b.periodStart.localeCompare(a.periodStart));
      const latest = subCharges[0] ?? null;
      return {
        account: sub.account,
        description: sub.description,
        username: sub.username,
        orgId: sub.orgId,
        orgName: sub.orgId ? orgName.get(sub.orgId) ?? null : null,
        ignored: sub.ignored,
        suggestedOrgId: sub.orgId || sub.ignored ? null : suggestOrgId(sub, orgs),
        didCount: subDids.length,
        options: {
          smsEnabled: subDids.some((did) => did.smsEnabled),
          cnam: subDids.some((did) => did.cnam),
          e911: subDids.some((did) => did.e911Enabled),
          flat: subDids.filter((did) => did.billingType === 'flat').length,
          perMinute: subDids.filter((did) => did.billingType === 'per_minute').length,
        },
        closedMonth: latest ? {
          periodStart: latest.periodStart,
          periodEnd: latest.periodEnd,
          answeredBilledSeconds: latest.answeredBilledSeconds,
          amount: latest.amount,
          amountField: latest.amountField,
          billingStatus: latest.billingStatus,
        } : null,
      };
    }),
  };
}

export async function saveVoipmsIntegration(input: {
  partnerId: string;
  apiUsername?: string;
  apiPassword?: string;
  userId: string;
}): Promise<string> {
  const [existing] = await db.select().from(voipmsIntegrations).where(eq(voipmsIntegrations.partnerId, input.partnerId)).limit(1);
  if (!existing && (!input.apiUsername || !input.apiPassword)) {
    throw new VoipmsMapRefusedError('API username and API password are required', 400);
  }
  const username = input.apiUsername
    ? sealVoipmsSecret(USERNAME_COLUMN, input.apiUsername)
    : existing!.apiUsernameEncrypted;
  const password = input.apiPassword
    ? sealVoipmsSecret(PASSWORD_COLUMN, input.apiPassword)
    : existing!.apiPasswordEncrypted;
  if (existing) {
    await db.update(voipmsIntegrations).set({
      apiUsernameEncrypted: username,
      apiPasswordEncrypted: password,
      isActive: true,
      updatedAt: new Date(),
    }).where(eq(voipmsIntegrations.id, existing.id));
    return existing.id;
  }
  const [created] = await db.insert(voipmsIntegrations).values({
    partnerId: input.partnerId,
    apiUsernameEncrypted: username,
    apiPasswordEncrypted: password,
    createdBy: input.userId,
  }).returning({ id: voipmsIntegrations.id });
  if (!created) throw new Error('Failed to save VoIP.ms integration');
  return created.id;
}