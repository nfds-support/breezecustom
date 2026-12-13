import { withBase } from '@/lib/basePath';
import { EmptyState, PageHeader, ROW, CELL, TH } from './ui';

export type PortalSolutionSummary = {
  id: string;
  name: string;
  summary?: string | null;
  hostingNote?: string | null;
};

export function SolutionList({ solutions }: { solutions: PortalSolutionSummary[] }) {
  return (
    <div data-testid="portal-solutions-list">
      <PageHeader title="Solutions" lede="Pick a solution to see its tickets, hosts, billing, documentation, releases, and notices." />
      {solutions.length === 0 ? (
        <EmptyState title="No solutions yet">Your IT team has not published a solution for this organization.</EmptyState>
      ) : (
        <table className="w-full">
          <thead>
            <tr>
              <th className={TH}>Solution</th>
              <th className={TH}>Hosting</th>
            </tr>
          </thead>
          <tbody>
            {solutions.map((solution) => (
              <tr key={solution.id} className={ROW} data-testid={`portal-solution-row-${solution.id}`}>
                <td className={CELL}>
                  <a href={withBase(`/solutions/${solution.id}`)}>{solution.name}</a>
                  {solution.summary ? <p>{solution.summary}</p> : null}
                </td>
                <td className={CELL}>{solution.hostingNote ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
