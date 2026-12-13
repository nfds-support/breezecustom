import { withBase } from '@/lib/basePath';
import { money } from '@/lib/format';
import { CELL, EmptyState, PageHeader, ROW, TH } from './ui';

const COLUMNS = [
  ['recommended', 'Recommended'],
  ['q1', 'Q1'],
  ['q2', 'Q2'],
  ['q3', 'Q3'],
  ['q4', 'Q4'],
  ['implemented', 'Implemented'],
] as const;

export type PortalRoadmap = {
  cards: Array<{
    id: string;
    title: string;
    body: string;
    column: string;
    amount: string | null;
    currencyCode: string | null;
    quote: { id: string; quoteNumber: string | null; status: string; proposalPath: string | null } | null;
    ticket: { subject: string; ticketNumber: string } | null;
    solution: { name: string } | null;
  }>;
  reviews: Array<{
    id: string;
    calendarYear: number;
    quarter: number;
    narrative: string;
    reportRuns: Array<{ id: string; name: string }>;
  }>;
};

export function RoadmapBoard({ board }: { board: PortalRoadmap }) {
  const empty = board.cards.length === 0 && board.reviews.length === 0;
  return (
    <div data-testid="portal-roadmap">
      <PageHeader title="Roadmap" lede="Recommendations, the quarter they are planned for, and published quarterly reviews." />
      {empty ? (
        <EmptyState title="Nothing published yet">Your IT team will share the roadmap here.</EmptyState>
      ) : (
        <div className="space-y-8">
          {COLUMNS.map(([key, label]) => {
            const cards = board.cards.filter((card) => card.column === key);
            return (
              <section key={key} data-testid={`portal-roadmap-column-${key}`}>
                <h2 className="font-display text-lg font-semibold">{label}</h2>
                {cards.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No items in this column.</p> : (
                  <table className="mt-2 w-full">
                    <thead>
                      <tr>
                        <th className={TH} scope="col">Item</th>
                        <th className={TH} scope="col">Amount</th>
                        <th className={TH} scope="col">Links</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {cards.map((card) => (
                        <tr key={card.id} className={ROW} data-testid={`portal-roadmap-card-${card.id}`}>
                          <td className={CELL}>
                            <p className="font-medium">{card.title}</p>
                            {card.body && <p className="mt-1 text-sm text-muted-foreground">{card.body}</p>}
                          </td>
                          <td className={CELL}>{card.amount && card.currencyCode ? money(card.amount, card.currencyCode) : '—'}</td>
                          <td className={CELL}>
                            {card.quote?.proposalPath && (
                              <a className="underline" href={withBase(card.quote.proposalPath)}>
                                {card.quote.quoteNumber ?? 'Proposal'}
                              </a>
                            )}
                            {card.ticket && <span className="ml-2 text-sm">{card.ticket.ticketNumber}</span>}
                            {card.solution && <span className="ml-2 text-sm">{card.solution.name}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            );
          })}
          <section data-testid="portal-roadmap-reviews">
            <h2 className="font-display text-lg font-semibold">Quarterly reviews</h2>
            {board.reviews.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No published reviews yet.</p> : (
              <ul className="mt-3 space-y-4">
                {board.reviews.map((review) => (
                  <li key={review.id} className="border-y border-border/70 py-3">
                    <p className="font-medium">{review.calendarYear} Q{review.quarter}</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{review.narrative}</p>
                    {review.reportRuns.length > 0 && (
                      <p className="mt-2 text-sm text-muted-foreground">{review.reportRuns.map((run) => run.name).join(', ')}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
