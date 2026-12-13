import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, withDbTransaction } from '../db';
import { alerts, ticketAlertLinks, tickets } from '../db/schema';
import {
  createTicketFromAlert,
  linkAlertToTicket,
  TicketServiceError,
  type TicketActor,
} from './ticketService';

const OPEN_STATUSES = ['new', 'open', 'pending', 'on_hold'] as const;
const AUTO_TICKET_CATEGORIES = new Set(['malware', 'phishing']);

const ACTOR: TicketActor = { kind: 'system', source: 'scheduler', name: 'DNS threat' };

export function isAutoTicketDnsCategory(category: string): boolean {
  return AUTO_TICKET_CATEGORIES.has(category);
}

/**
 * One open ticket per device for malware and phishing DNS threats.
 * Other blocked categories raise the existing alert and do not open a ticket.
 * A missing device means the event stays staff-only and opens nothing.
 */
export async function ensureDnsThreatTicket(input: {
  orgId: string;
  deviceId: string | null;
  category: string;
  alertId: string | null;
}): Promise<{ ticketId: string | null; reason: string }> {
  if (!input.deviceId) return { ticketId: null, reason: 'no_device' };
  if (!isAutoTicketDnsCategory(input.category)) return { ticketId: null, reason: 'category_not_ticketed' };

  const existing = await findOpenDnsThreatTicket(input.orgId, input.deviceId);
  const alertId = input.alertId ?? await latestDnsThreatAlertId(input.orgId, input.deviceId, input.category);

  if (existing) {
    if (alertId) await linkIfNew(existing, alertId);
    await linkTicketToDeviceSolutions(input.orgId, input.deviceId, existing);
    return { ticketId: existing, reason: 'reused' };
  }

  if (!alertId) return { ticketId: null, reason: 'no_alert' };

  try {
    const ticket = await createTicketFromAlert(alertId, ACTOR);
    await linkTicketToDeviceSolutions(input.orgId, input.deviceId, ticket.id);
    return { ticketId: ticket.id, reason: 'created' };
  } catch (err) {
    if (err instanceof TicketServiceError && err.code === 'service_management_off') {
      return { ticketId: null, reason: 'service_management_off' };
    }
    throw err;
  }
}

async function findOpenDnsThreatTicket(orgId: string, deviceId: string): Promise<string | null> {
  const rows = await db
    .select({ id: tickets.id })
    .from(tickets)
    .innerJoin(ticketAlertLinks, and(
      eq(ticketAlertLinks.ticketId, tickets.id),
      eq(ticketAlertLinks.orgId, tickets.orgId),
    ))
    .innerJoin(alerts, eq(alerts.id, ticketAlertLinks.alertId))
    .where(and(
      eq(tickets.orgId, orgId),
      eq(tickets.deviceId, deviceId),
      isNull(tickets.deletedAt),
      inArray(tickets.status, [...OPEN_STATUSES]),
      inArray(alerts.configItemName, ['dns_threat_malware', 'dns_threat_phishing']),
    ))
    .orderBy(desc(tickets.createdAt))
    .limit(1);
  return rows[0]?.id ?? null;
}

async function latestDnsThreatAlertId(orgId: string, deviceId: string, category: string): Promise<string | null> {
  const rows = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(
      eq(alerts.orgId, orgId),
      eq(alerts.deviceId, deviceId),
      eq(alerts.configItemName, `dns_threat_${category}`),
    ))
    .orderBy(desc(alerts.triggeredAt))
    .limit(1);
  return rows[0]?.id ?? null;
}

async function linkIfNew(ticketId: string, alertId: string): Promise<void> {
  try {
    await linkAlertToTicket(ticketId, alertId, ACTOR, 'auto');
  } catch (err) {
    if (err instanceof TicketServiceError && err.status === 409) return;
    throw err;
  }
}

async function linkTicketToDeviceSolutions(orgId: string, deviceId: string, ticketId: string): Promise<void> {
  try {
    await withDbTransaction(async () => {
      await db.execute(sql`
        INSERT INTO solutions_tickets (org_id, solution_id, ticket_id)
        SELECT ${orgId}::uuid, solution_id, ${ticketId}::uuid
          FROM solutions_devices
         WHERE org_id = ${orgId}::uuid AND device_id = ${deviceId}::uuid
        ON CONFLICT DO NOTHING
      `);
    });
  } catch (err) {
    console.error('[DnsThreatTickets] solution link skipped', err instanceof Error ? err.message : 'link failed');
  }
}
