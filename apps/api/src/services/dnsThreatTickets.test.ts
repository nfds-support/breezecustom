import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  createTicketFromAlert: vi.fn(),
  linkAlertToTicket: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: mocks.select, execute: mocks.execute },
  withDbTransaction: async (fn: () => Promise<unknown>) => fn(),
}));

vi.mock('./ticketService', () => ({
  createTicketFromAlert: mocks.createTicketFromAlert,
  linkAlertToTicket: mocks.linkAlertToTicket,
  TicketServiceError: class TicketServiceError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status = 400, code?: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));

import { ensureDnsThreatTicket } from './dnsThreatTickets';

function chain(rows: unknown[]) {
  const limit = vi.fn().mockResolvedValue(rows);
  const orderBy = vi.fn().mockReturnValue({ limit });
  const where = vi.fn().mockReturnValue({ orderBy, limit });
  const innerJoin = vi.fn().mockReturnValue({ innerJoin: vi.fn().mockReturnValue({ where }), where });
  return { from: vi.fn().mockReturnValue({ innerJoin, where }) };
}

describe('ensureDnsThreatTicket', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.execute.mockResolvedValue([]);
  });

  it('does not open a ticket for a non-malware block', async () => {
    await expect(ensureDnsThreatTicket({
      orgId: 'org-1', deviceId: 'dev-1', category: 'adware', alertId: 'alert-1',
    })).resolves.toEqual({ ticketId: null, reason: 'category_not_ticketed' });
    expect(mocks.createTicketFromAlert).not.toHaveBeenCalled();
  });

  it('does not open a ticket when the event has no device', async () => {
    await expect(ensureDnsThreatTicket({
      orgId: 'org-1', deviceId: null, category: 'malware', alertId: 'alert-1',
    })).resolves.toEqual({ ticketId: null, reason: 'no_device' });
  });

  it('reuses the open ticket for the device', async () => {
    mocks.select.mockReturnValueOnce(chain([{ id: 'ticket-1' }]));
    mocks.linkAlertToTicket.mockResolvedValue({});
    await expect(ensureDnsThreatTicket({
      orgId: 'org-1', deviceId: 'dev-1', category: 'phishing', alertId: 'alert-2',
    })).resolves.toEqual({ ticketId: 'ticket-1', reason: 'reused' });
    expect(mocks.createTicketFromAlert).not.toHaveBeenCalled();
    expect(mocks.linkAlertToTicket).toHaveBeenCalled();
  });

  it('opens one ticket when the device has none', async () => {
    mocks.select.mockReturnValueOnce(chain([]));
    mocks.createTicketFromAlert.mockResolvedValue({ id: 'ticket-new' });
    await expect(ensureDnsThreatTicket({
      orgId: 'org-1', deviceId: 'dev-1', category: 'malware', alertId: 'alert-1',
    })).resolves.toEqual({ ticketId: 'ticket-new', reason: 'created' });
  });
});
