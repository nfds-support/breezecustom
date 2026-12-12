import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { solutionTicketMayReply, solutionTicketReadable } from './solutionTicketAccess';

const dialect = new PgDialect();

function compile(sql: ReturnType<typeof solutionTicketReadable>) {
  return dialect.sqlToQuery(sql);
}

describe('solution ticket visibility', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const solutionId = '22222222-2222-4222-8222-222222222222';

  it('lets a manager read linked tickets through the manager table', () => {
    const query = compile(solutionTicketReadable({
      id: '33333333-3333-4333-8333-333333333333',
      contactId: '44444444-4444-4444-8444-444444444444',
      email: 'manager@example.test',
      orgId,
    }, solutionId));
    expect(query.sql).toContain('solutions_portal_managers');
    expect(query.sql).toContain('solutions_tickets');
    expect(query.params).toContain(solutionId);
  });

  it('lets a watcher match contact or email without granting /tickets ownership', () => {
    const query = compile(solutionTicketReadable({
      id: '33333333-3333-4333-8333-333333333333',
      contactId: null,
      email: 'Copy@Example.test',
      orgId,
    }, solutionId));
    expect(query.sql).toContain('solutions_ticket_watchers');
    expect(query.sql.toLowerCase()).toContain('lower');
  });

  it('does not let a watcher reply', () => {
    expect(solutionTicketMayReply(
      { id: '33333333-3333-4333-8333-333333333333', contactId: null },
      { submittedBy: '55555555-5555-4555-8555-555555555555', requesterContactId: null },
    )).toBe(false);
  });

  it('lets the requester reply', () => {
    expect(solutionTicketMayReply(
      { id: '33333333-3333-4333-8333-333333333333', contactId: '44444444-4444-4444-8444-444444444444' },
      { submittedBy: '33333333-3333-4333-8333-333333333333', requesterContactId: null },
    )).toBe(true);
  });
});
