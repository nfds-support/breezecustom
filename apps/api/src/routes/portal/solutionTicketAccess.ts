import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { tickets } from '../../db/schema';
import { portalTicketReadAccess } from './ticketReadAccess';

export type SolutionPortalUser = {
  id: string;
  contactId: string | null;
  email: string;
  orgId: string;
};

/**
 * Solution-route ticket reads. The ordinary /tickets list stays on
 * portalTicketReadAccess and is not widened here.
 *
 * A client manager sees every non-deleted, non-tombstone ticket linked to a
 * solution of their organization. Anyone else sees a linked ticket when the
 * existing ownership and merge-survivor rules already grant it, or when a
 * watcher matches their contact or email. Watchers can read. Reply stays on
 * the ownership rule in the ticket write routes.
 */
export function solutionTicketReadable(user: SolutionPortalUser, solutionId: string): SQL {
  const manager = user.contactId == null
    ? sql`false`
    : sql`EXISTS (
        SELECT 1 FROM solutions_portal_managers m
         WHERE m.org_id = ${user.orgId}::uuid
           AND m.contact_id = ${user.contactId}::uuid
      )`;
  const watcher = user.contactId == null
    ? sql`EXISTS (
        SELECT 1 FROM solutions_ticket_watchers w
         WHERE w.ticket_id = ${tickets.id}
           AND w.org_id = ${tickets.orgId}
           AND w.email IS NOT NULL
           AND lower(w.email) = lower(${user.email})
      )`
    : sql`EXISTS (
        SELECT 1 FROM solutions_ticket_watchers w
         WHERE w.ticket_id = ${tickets.id}
           AND w.org_id = ${tickets.orgId}
           AND (
             w.contact_id = ${user.contactId}::uuid
             OR (w.email IS NOT NULL AND lower(w.email) = lower(${user.email}))
           )
      )`;
  return and(
    eq(tickets.orgId, user.orgId),
    isNull(tickets.deletedAt),
    isNull(tickets.mergedIntoTicketId),
    sql`EXISTS (
      SELECT 1 FROM solutions_tickets st
       WHERE st.ticket_id = ${tickets.id}
         AND st.org_id = ${tickets.orgId}
         AND st.solution_id = ${solutionId}::uuid
    )`,
    or(manager, portalTicketReadAccess(user), watcher)!,
  )!;
}

export function solutionTicketMayReply(user: { id: string; contactId: string | null }, ticket: { submittedBy: string | null; requesterContactId: string | null }): boolean {
  if (ticket.submittedBy === user.id) return true;
  if (user.contactId != null && ticket.requesterContactId === user.contactId) return true;
  return false;
}
