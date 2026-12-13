import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/components/shared/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/permissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import OrgRoadmapTab from './OrgRoadmapTab';
import type { OrgFetch } from './orgRecordFetch';

const ORG = 'org-1';
const CARD = '11111111-1111-4111-8111-111111111111';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('OrgRoadmapTab', () => {
  let orgFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.location.hash = '';
    orgFetch = vi.fn(async (path: string) => {
      if (path.endsWith('/roadmap')) {
        return json({ data: {
          cards: [{
            id: CARD, title: 'Replace firewall', body: '', column: 'q1', sortOrder: 0,
            amount: null, currencyCode: null, portalVisible: true, quoteId: 'q1', ticketId: null, solutionId: null,
            quote: { id: 'q1', quoteNumber: 'Q-1', title: 'Firewall', status: 'accepted', proposalPath: '/quotes/q1' },
            ticket: null, solution: null, offerImplemented: true,
          }],
          reviews: [{ id: 'r1', calendarYear: 2026, quarter: 1, narrative: 'Done', status: 'draft', cardIds: [CARD], reportRuns: [] }],
        } });
      }
      return json({ data: { quotes: [], tickets: [], solutions: [], reportRuns: [] } });
    });
  });

  it('keeps the selected card in the hash and offers Implemented when the quote is accepted', async () => {
    render(<OrgRoadmapTab orgId={ORG} orgFetch={orgFetch as unknown as OrgFetch} />);
    await screen.findByTestId(`org-roadmap-card-${CARD}`);
    await userEvent.click(screen.getByTestId(`org-roadmap-card-${CARD}`));
    expect(window.location.hash).toBe(`#roadmap/${CARD}`);
    expect(screen.getByTestId('org-roadmap-offer-implemented')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /accept/i })).toBeNull();
  });

  it('moves a card with the column control', async () => {
    render(<OrgRoadmapTab orgId={ORG} orgFetch={orgFetch as unknown as OrgFetch} />);
    await userEvent.click(await screen.findByTestId(`org-roadmap-card-${CARD}`));
    await userEvent.selectOptions(screen.getByTestId('org-roadmap-column'), 'implemented');
    await userEvent.click(screen.getByRole('button', { name: 'orgRecord.roadmap.save' }));
    await waitFor(() => expect(orgFetch.mock.calls.some(([path, init]) => String(path).includes(`/cards/${CARD}`) && init?.method === 'PATCH')).toBe(true));
  });

  it('saves a draft review before publish', async () => {
    render(<OrgRoadmapTab orgId={ORG} orgFetch={orgFetch as unknown as OrgFetch} />);
    await userEvent.click(await screen.findByTestId('org-roadmap-save-review-r1'));
    await waitFor(() => expect(orgFetch.mock.calls.some(([path, init]) => String(path).includes('/reviews/r1') && init?.method === 'PATCH')).toBe(true));
  });
});
