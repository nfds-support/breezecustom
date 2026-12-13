import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { db } from '../../db';
import { devices, dnsSecurityEvents } from '../../db/schema';
import { DNS_THREAT_CATEGORIES } from '../../db/schema/dnsSecurity';

export interface PortalDnsThreatEvent {
  id: string;
  deviceId: string;
  hostname: string;
  domain: string;
  category: string;
  timestamp: string;
}

/**
 * Blocked DNS threat events a portal user may see.
 * Unmapped events (no device) stay out: the portal cannot attribute them.
 * `deviceIds`, when passed, further limits the list to those hosts.
 */
export async function portalDnsThreatEvents(
  orgId: string,
  deviceIds?: readonly string[],
): Promise<PortalDnsThreatEvent[]> {
  if (deviceIds && deviceIds.length === 0) return [];

  const conditions = [
    eq(dnsSecurityEvents.orgId, orgId),
    eq(dnsSecurityEvents.action, 'blocked'),
    inArray(dnsSecurityEvents.category, [...DNS_THREAT_CATEGORIES]),
    isNotNull(dnsSecurityEvents.deviceId),
    eq(devices.orgId, orgId),
    eq(devices.isEphemeral, false),
  ];
  if (deviceIds) conditions.push(inArray(dnsSecurityEvents.deviceId, [...deviceIds]));

  const rows = await db
    .select({
      id: dnsSecurityEvents.id,
      deviceId: dnsSecurityEvents.deviceId,
      hostname: devices.hostname,
      domain: dnsSecurityEvents.domain,
      category: dnsSecurityEvents.category,
      timestamp: dnsSecurityEvents.timestamp,
    })
    .from(dnsSecurityEvents)
    .innerJoin(devices, eq(devices.id, dnsSecurityEvents.deviceId))
    .where(and(...conditions))
    .orderBy(desc(dnsSecurityEvents.timestamp), desc(dnsSecurityEvents.id))
    .limit(100);

  return rows.flatMap((row) => {
    if (!row.deviceId || !row.category) return [];
    return [{
      id: row.id,
      deviceId: row.deviceId,
      hostname: row.hostname,
      domain: row.domain,
      category: row.category,
      timestamp: row.timestamp.toISOString(),
    }];
  });
}
