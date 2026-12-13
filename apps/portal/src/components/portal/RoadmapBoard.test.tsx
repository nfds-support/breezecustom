// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RoadmapBoard } from './RoadmapBoard';

describe('RoadmapBoard', () => {
  it('renders the six columns and a sent-quote proposal link', () => {
    render(<RoadmapBoard board={{
      cards: [{
        id: 'c1', title: 'Firewall', body: 'Replace', column: 'q2', amount: '10.00', currencyCode: 'USD',
        quote: { id: 'q1', quoteNumber: 'Q-9', status: 'sent', proposalPath: '/quotes/q1' },
        ticket: null, solution: null,
      }],
      reviews: [{ id: 'r1', calendarYear: 2026, quarter: 2, narrative: 'On track', reportRuns: [{ id: 'run', name: 'Patch posture' }] }],
    }} />);
    for (const key of ['recommended', 'q1', 'q2', 'q3', 'q4', 'implemented']) {
      expect(screen.getByTestId(`portal-roadmap-column-${key}`)).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Q-9' }).getAttribute('href')).toContain('/quotes/q1');
    expect(screen.getByText('Patch posture')).toBeInTheDocument();
    expect(screen.queryByText(/margin|win rate|MRR|utilization/i)).toBeNull();
  });
});
