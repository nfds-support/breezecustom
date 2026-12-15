import type { EdrDetectionStatus, EdrEndpointHealth, EdrIsolationState, EdrSeverity } from '@breeze/shared';
import { normalizeMacs, osPlatformFromName, parseVendorDate } from '../normalize';
import type { VendorEdrDetection, VendorEdrEndpoint } from '../types';
import type { CiscoDevice, CiscoEvent } from './client';

const SEVERITY: Readonly<Record<string, EdrSeverity>> = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  info: 'info',
};

const THREAT_TYPES = new Set([
  'threat detected',
  'threat quarantined',
  'quarantine failure',
  'cloud recall detection',
  'cloud recall quarantine successful',
  'exploit prevention',
  'executed malware',
]);

const MITIGATED_TYPES = new Set([
  'threat quarantined',
  'cloud recall quarantine successful',
]);

function text(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function firstLabel(name: string): string {
  return name.split('.')[0] ?? name;
}

function isolationOf(d: CiscoDevice): EdrIsolationState {
  const raw = typeof d.isolation === 'string'
    ? d.isolation
    : (d.isolation && typeof d.isolation === 'object' ? d.isolation.status : d.isolation_status);
  const s = (raw ?? '').toLowerCase();
  if (s === 'isolated') return 'isolated';
  if (s === 'not_isolated' || s === 'not isolated') return 'not_isolated';
  if (s === 'pending' || s === 'pending_start' || s === 'pending_stop') return 'pending';
  return 'unknown';
}

function healthOf(d: CiscoDevice): EdrEndpointHealth {
  if (d.active === true) return 'healthy';
  if (d.active === false) return 'unhealthy';
  return 'unknown';
}

export function deviceId(d: CiscoDevice): string | null {
  return text(d.guid) ?? text(d.device_guid) ?? text(d.connector_guid);
}

export function toVendorEndpoint(d: CiscoDevice, vendorTenantId: string): VendorEdrEndpoint | null {
  const id = deviceId(d);
  if (!id) return null;
  const hostnameRaw = text(d.hostname);
  const osName = text(d.operatingSystem) ?? text(d.operating_system);
  const addrs = d.networkAddresses ?? d.network_addresses ?? [];
  const macs = normalizeMacs(addrs.map((a) => a.mac).filter((m): m is string => typeof m === 'string'));
  const ips = [
    ...addrs.map((a) => text(a.ip)).filter((ip): ip is string => ip !== null),
    ...(d.internal_ips ?? []).map((ip) => text(ip)).filter((ip): ip is string => ip !== null),
    text(d.external_ip),
  ].filter((ip): ip is string => ip !== null);
  return {
    vendorEndpointId: id,
    vendorTenantId,
    hostname: hostnameRaw ? firstLabel(hostnameRaw.replace(/\.$/, '')) : null,
    fqdn: hostnameRaw && hostnameRaw.includes('.') ? hostnameRaw.replace(/\.$/, '') : null,
    serialNumber: null,
    macAddresses: macs,
    ipAddresses: [...new Set(ips)].slice(0, 16),
    osPlatform: osPlatformFromName(osName),
    osName,
    endpointType: 'unknown',
    agentVersion: text(d.connectorVersion) ?? text(d.connector_version),
    health: healthOf(d),
    online: d.active ?? null,
    isolationState: isolationOf(d),
    tamperProtection: null,
    policyName: text(d.policy?.name),
    lastSeenAt: parseVendorDate(d.lastSeen ?? d.last_seen ?? d.last_seen_at),
    raw: { connector_guid: d.connector_guid ?? null },
  };
}

export function isThreatEvent(e: CiscoEvent): boolean {
  const t = (e.event_type ?? '').trim().toLowerCase();
  if (!t) return false;
  if (THREAT_TYPES.has(t)) return true;
  return t.includes('threat') || t.includes('quarantine') || t.includes('malware') || t.includes('exploit');
}

function eventTime(e: CiscoEvent): Date | null {
  return parseVendorDate(e.date) ?? parseVendorDate(e.timestamp);
}

function detectionId(e: CiscoEvent): string | null {
  if (e.detection_id !== null && e.detection_id !== undefined && String(e.detection_id).trim() !== '') {
    return String(e.detection_id).trim();
  }
  if (e.id !== null && e.id !== undefined && String(e.id).trim() !== '') return String(e.id).trim();
  return null;
}

function statusOf(events: CiscoEvent[]): { status: EdrDetectionStatus; vendorStatus: string } {
  const types = events.map((e) => (e.event_type ?? '').trim().toLowerCase());
  if (types.some((t) => MITIGATED_TYPES.has(t))) return { status: 'mitigated', vendorStatus: 'quarantined' };
  if (types.some((t) => t === 'quarantine failure')) return { status: 'open', vendorStatus: 'quarantine_failure' };
  const named = events.find((e) => text(e.event_type))?.event_type ?? 'Threat Detected';
  return { status: 'open', vendorStatus: named };
}

/**
 * Group threat events that share a detection_id into one detection. Events
 * whose connector is not in `connectorIds` are dropped so an MSSP feed cannot
 * write another customer's detection onto this tenant.
 */
export function toDetections(
  events: CiscoEvent[],
  vendorTenantId: string,
  connectorIds: ReadonlySet<string>,
): VendorEdrDetection[] {
  const groups = new Map<string, CiscoEvent[]>();
  for (const e of events) {
    if (!isThreatEvent(e)) continue;
    const connector = text(e.connector_guid) ?? text(e.computer?.connector_guid);
    if (!connector || !connectorIds.has(connector)) continue;
    const id = detectionId(e);
    if (!id) continue;
    const list = groups.get(id) ?? [];
    list.push(e);
    groups.set(id, list);
  }

  const out: VendorEdrDetection[] = [];
  for (const [id, group] of groups) {
    const times = group.map(eventTime).filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime());
    const latest = group.slice().sort((a, b) => (eventTime(b)?.getTime() ?? 0) - (eventTime(a)?.getTime() ?? 0))[0]!;
    const headline = group.find((e) => (e.event_type ?? '').toLowerCase() === 'threat detected') ?? latest;
    const { status, vendorStatus } = statusOf(group);
    const sevKey = (headline.severity ?? '').trim().toLowerCase();
    const connector = text(headline.connector_guid) ?? text(headline.computer?.connector_guid);
    out.push({
      vendorDetectionId: id,
      vendorKind: 'detection',
      vendorTenantId,
      vendorEndpointId: connector,
      severity: SEVERITY[sevKey] ?? 'unknown',
      vendorSeverity: text(headline.severity),
      status,
      vendorStatus,
      title: text(headline.detection) ?? text(headline.event_type) ?? 'Cisco Secure Endpoint detection',
      category: text(headline.event_type),
      threatName: text(headline.detection),
      filePath: text(headline.file?.file_path),
      processName: text(headline.file?.parent?.file_name) ?? text(headline.file?.file_name),
      mitreTechniques: (headline.techniques ?? []).filter((t) => typeof t === 'string').slice(0, 32),
      detectedAt: times[0] ?? null,
      resolvedAt: status === 'mitigated' ? (times[times.length - 1] ?? null) : null,
      lastVendorUpdateAt: times[times.length - 1] ?? null,
      details: {
        event_types: [...new Set(group.map((e) => e.event_type).filter((t): t is string => typeof t === 'string'))],
        sha256: text(headline.file?.identity?.sha256),
      },
    });
  }
  return out;
}
