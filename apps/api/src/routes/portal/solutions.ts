import { Hono } from 'hono';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { zValidator } from '../../lib/validation';
import { db } from '../../db';
import {
  contractLines,
  contracts,
  devices,
  invoiceLines,
  invoices,
  portalBranding,
  ticketComments,
  tickets,
} from '../../db/schema';
import { createTicket, TicketServiceError } from '../../services/ticketService';
import { customerTicketNumber } from '@breeze/shared';
import { createTicketSchema, ticketParamSchema } from './schemas';
import { validatePortalCookieCsrfRequest } from './helpers';
import { solutionTicketMayReply, solutionTicketReadable } from './solutionTicketAccess';
import { sanitizeRichTextHtml } from '../../services/richTextSanitize';
import { portalDnsThreatEvents } from '../../services/portal/dnsThreatPortal';

export const portalSolutionsRoutes = new Hono();

const solutionParam = z.object({ id: z.string().uuid() });
const solutionTicketParam = z.object({ id: z.string().uuid(), ticketId: z.string().uuid() });

function viewer(c: { get: (key: 'portalAuth') => { user: { id: string; contactId: string | null; email: string; orgId: string } } }) {
  const auth = c.get('portalAuth');
  return {
    id: auth.user.id,
    contactId: auth.user.contactId,
    email: auth.user.email,
    orgId: auth.user.orgId,
  };
}

async function loadActiveSolution(orgId: string, id: string) {
  const rows = await db.execute(sql`
    SELECT id, name, slug, summary, hosting_note AS "hostingNote", status
      FROM solutions_solutions
     WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND status = 'active'
     LIMIT 1
  `) as unknown as Array<Record<string, unknown>> | { rows?: Array<Record<string, unknown>> };
  const list = Array.isArray(rows) ? rows : rows.rows ?? [];
  return list[0] ?? null;
}

portalSolutionsRoutes.get('/solutions', async (c) => {
  const user = viewer(c);
  const rows = await db.execute(sql`
    SELECT id, name, slug, summary, hosting_note AS "hostingNote"
      FROM solutions_solutions
     WHERE org_id = ${user.orgId}::uuid AND status = 'active'
     ORDER BY name
  `);
  const list = Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? []);
  return c.json({ data: list });
});

portalSolutionsRoutes.get('/solutions/:id', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const solution = await loadActiveSolution(user.orgId, c.req.valid('param').id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  return c.json({
    data: {
      ...solution,
      hostNote: 'Linked hosts are live agent devices. A destroyed host drops off this page. The solution stays. Your IT team can link a replacement host.',
    },
  });
});

portalSolutionsRoutes.get('/solutions/:id/tickets', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const rows = await db
    .select({
      id: tickets.id,
      ticketNumber: tickets.ticketNumber,
      internalNumber: tickets.internalNumber,
      subject: tickets.subject,
      status: tickets.status,
      priority: tickets.priority,
      ticketType: tickets.ticketType,
      createdAt: tickets.createdAt,
    })
    .from(tickets)
    .where(solutionTicketReadable(user, id))
    .orderBy(desc(tickets.createdAt), desc(tickets.id));
  return c.json({
    data: rows.map((row) => ({
      id: row.id,
      ticketNumber: customerTicketNumber(row),
      subject: row.subject,
      status: row.status,
      priority: row.priority,
      ticketType: row.ticketType,
      createdAt: row.createdAt,
      canReply: solutionTicketMayReply(user, {
        submittedBy: null,
        requesterContactId: null,
      }),
    })),
  });
});

portalSolutionsRoutes.get('/solutions/:id/tickets/:ticketId', zValidator('param', solutionTicketParam), async (c) => {
  const user = viewer(c);
  const { id, ticketId } = c.req.valid('param');
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const [ticket] = await db
    .select({
      id: tickets.id,
      ticketNumber: tickets.ticketNumber,
      internalNumber: tickets.internalNumber,
      subject: tickets.subject,
      description: tickets.description,
      status: tickets.status,
      priority: tickets.priority,
      ticketType: tickets.ticketType,
      submittedBy: tickets.submittedBy,
      requesterContactId: tickets.requesterContactId,
      createdAt: tickets.createdAt,
    })
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), solutionTicketReadable(user, id)))
    .limit(1);
  if (!ticket) return c.json({ error: 'Ticket not found' }, 404);
  const comments = await db
    .select({
      id: ticketComments.id,
      authorName: ticketComments.authorName,
      content: ticketComments.content,
      createdAt: ticketComments.createdAt,
    })
    .from(ticketComments)
    .where(and(
      eq(ticketComments.ticketId, ticket.id),
      eq(ticketComments.isPublic, true),
      isNull(ticketComments.deletedAt),
    ))
    .orderBy(desc(ticketComments.createdAt));
  return c.json({
    data: {
      ticket: {
        id: ticket.id,
        ticketNumber: customerTicketNumber(ticket),
        subject: ticket.subject,
        description: ticket.description,
        status: ticket.status,
        priority: ticket.priority,
        ticketType: ticket.ticketType,
        createdAt: ticket.createdAt,
        canReply: solutionTicketMayReply(user, ticket),
      },
      comments,
    },
  });
});

portalSolutionsRoutes.post('/solutions/:id/tickets', zValidator('param', solutionParam), zValidator('json', createTicketSchema), async (c) => {
  const csrfError = validatePortalCookieCsrfRequest(c);
  if (csrfError) return c.json({ error: csrfError }, 403);
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const payload = c.req.valid('json');
  let created: Awaited<ReturnType<typeof createTicket>>;
  try {
    created = await createTicket(
      {
        orgId: user.orgId,
        subject: payload.subject,
        description: payload.description,
        priority: payload.priority,
        formId: payload.formId,
        formResponses: payload.formResponses,
        source: 'portal',
        submittedBy: user.id,
        submitterEmail: user.email,
        requesterVerification: 'portal_user',
      },
      { kind: 'portal_user', portalUserId: user.id, name: user.email, email: user.email },
    );
  } catch (err) {
    if (err instanceof TicketServiceError) return c.json({ error: err.message }, err.status);
    throw err;
  }
  await db.execute(sql`
    INSERT INTO solutions_tickets (org_id, solution_id, ticket_id)
    VALUES (${user.orgId}::uuid, ${id}::uuid, ${created.id}::uuid)
    ON CONFLICT (solution_id, ticket_id) DO NOTHING
  `);
  return c.json({ data: { id: created.id, ticketNumber: customerTicketNumber(created) } }, 201);
});

portalSolutionsRoutes.get('/solutions/:id/dns-threats', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const [branding] = await db
    .select({ enableSecurity: portalBranding.enableSecurity })
    .from(portalBranding)
    .where(eq(portalBranding.orgId, user.orgId))
    .limit(1);
  if (branding?.enableSecurity !== true) {
    return c.json({ error: 'Security is not enabled', code: 'PORTAL_SECURITY_DISABLED' }, 403);
  }
  const linked = await db.execute(sql`
    SELECT device_id AS "deviceId" FROM solutions_devices
     WHERE solution_id = ${id}::uuid AND org_id = ${user.orgId}::uuid
  `) as unknown as Array<{ deviceId: string }>;
  const deviceIds = (Array.isArray(linked) ? linked : []).map((row) => row.deviceId);
  return c.json({ data: await portalDnsThreatEvents(user.orgId, deviceIds) });
});

portalSolutionsRoutes.get('/solutions/:id/infrastructure', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const linked = await db.execute(sql`
    SELECT device_id AS "deviceId" FROM solutions_devices
     WHERE solution_id = ${id}::uuid AND org_id = ${user.orgId}::uuid
  `) as unknown as Array<{ deviceId: string }>;
  const ids = (Array.isArray(linked) ? linked : []).map((row) => row.deviceId);
  if (ids.length === 0) {
    return c.json({
      data: [],
      note: 'No live host is linked. A destroyed host leaves this list. The solution is still here.',
    });
  }
  const rows = await db
    .select({
      id: devices.id,
      hostname: devices.hostname,
      displayName: devices.displayName,
      osType: devices.osType,
      osVersion: devices.osVersion,
      status: devices.status,
      lastSeenAt: devices.lastSeenAt,
    })
    .from(devices)
    .where(and(eq(devices.orgId, user.orgId), eq(devices.isEphemeral, false), inArray(devices.id, ids)));
  return c.json({ data: rows });
});

portalSolutionsRoutes.get('/solutions/:id/billing', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const linkedContracts = await db.execute(sql`
    SELECT contract_id AS "contractId" FROM solutions_contracts
     WHERE solution_id = ${id}::uuid AND org_id = ${user.orgId}::uuid
  `) as unknown as Array<{ contractId: string }>;
  const contractIds = (Array.isArray(linkedContracts) ? linkedContracts : []).map((row) => row.contractId);
  const contractRows = contractIds.length === 0 ? [] : await db
    .select({
      id: contracts.id,
      name: contracts.name,
      status: contracts.status,
      intervalMonths: contracts.intervalMonths,
      currencyCode: contracts.currencyCode,
    })
    .from(contracts)
    .where(and(eq(contracts.orgId, user.orgId), inArray(contracts.id, contractIds)));
  const lines = contractIds.length === 0 ? [] : await db
    .select({
      contractId: contractLines.contractId,
      description: contractLines.description,
      unitPrice: contractLines.unitPrice,
      lineType: contractLines.lineType,
    })
    .from(contractLines)
    .where(and(eq(contractLines.orgId, user.orgId), inArray(contractLines.contractId, contractIds)));
  const linkedInvoices = await db.execute(sql`
    SELECT invoice_id AS "invoiceId" FROM solutions_invoices
     WHERE solution_id = ${id}::uuid AND org_id = ${user.orgId}::uuid
  `) as unknown as Array<{ invoiceId: string }>;
  const invoiceIds = (Array.isArray(linkedInvoices) ? linkedInvoices : []).map((row) => row.invoiceId);
  const fromContracts = contractIds.length === 0 ? [] : await db
    .select({ invoiceId: invoiceLines.invoiceId })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.orgId, user.orgId), inArray(invoiceLines.sourceContractId, contractIds)));
  const allInvoiceIds = [...new Set([...invoiceIds, ...fromContracts.map((row) => row.invoiceId)])];
  const invoiceRows = allInvoiceIds.length === 0 ? [] : await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      total: invoices.total,
      currencyCode: invoices.currencyCode,
    })
    .from(invoices)
    .where(and(eq(invoices.orgId, user.orgId), ne(invoices.status, 'draft'), inArray(invoices.id, allInvoiceIds)));
  return c.json({
    data: {
      contracts: contractRows.map((row) => ({
        ...row,
        billing: row.status === 'draft' ? 'not_yet_billing' : row.status,
        lines: lines.filter((line) => line.contractId === row.id),
      })),
      invoices: invoiceRows,
    },
  });
});

portalSolutionsRoutes.get('/solutions/:id/releases', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const rows = await db.execute(sql`
    SELECT id, version, title, release_notes AS "releaseNotes", published_at AS "publishedAt"
      FROM solutions_releases
     WHERE solution_id = ${id}::uuid AND org_id = ${user.orgId}::uuid AND status = 'published'
     ORDER BY published_at DESC NULLS LAST
  `);
  return c.json({ data: Array.isArray(rows) ? rows : [] });
});

portalSolutionsRoutes.get('/solutions/:id/docs', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const present = await db.execute(sql`SELECT to_regclass('public.solutions_hudu_articles') IS NOT NULL AS present`);
  const presentRows = Array.isArray(present) ? present : ((present as { rows?: Array<{ present?: boolean }> }).rows ?? []);
  if (!presentRows[0] || !(presentRows[0] as { present?: boolean }).present) {
    return c.json({ data: [] });
  }
  const rows = await db.execute(sql`
    SELECT a.id, a.title, a.body, a.hudu_url AS "huduUrl"
      FROM solutions_hudu_article_links l
      JOIN solutions_hudu_articles a ON a.id = l.article_id AND a.org_id = l.org_id
     WHERE l.solution_id = ${id}::uuid
       AND l.org_id = ${user.orgId}::uuid
       AND a.portal_visible = true
       AND a.staff_only = false
       AND a.draft = false
       AND a.archived_at IS NULL
     ORDER BY a.title
  `);
  const list = Array.isArray(rows) ? rows : ((rows as { rows?: Array<Record<string, unknown>> }).rows ?? []);
  return c.json({
    data: list.map((row) => ({
      id: row.id,
      title: row.title,
      bodyHtml: sanitizeRichTextHtml(typeof row.body === 'string' ? row.body : ''),
      huduUrl: typeof row.huduUrl === 'string' ? row.huduUrl : null,
    })),
  });
});

portalSolutionsRoutes.get('/solutions/:id/notices', zValidator('param', solutionParam), async (c) => {
  const user = viewer(c);
  const id = c.req.valid('param').id;
  const solution = await loadActiveSolution(user.orgId, id);
  if (!solution) return c.json({ error: 'Solution not found' }, 404);
  const rows = await db.execute(sql`
    SELECT id, kind, title, body, status, window_start AS "windowStart", window_end AS "windowEnd", published_at AS "publishedAt"
      FROM solutions_notices
     WHERE solution_id = ${id}::uuid
       AND org_id = ${user.orgId}::uuid
       AND status IN ('published', 'scheduled')
     ORDER BY window_start DESC NULLS LAST
  `);
  return c.json({ data: Array.isArray(rows) ? rows : [] });
});
