import { EmptyState } from './ui';

export interface DnsThreatRow {
  id: string;
  hostname: string;
  domain: string;
  category: string;
  timestamp: string;
}

export function SecurityDnsThreats({ events }: { events: DnsThreatRow[] }) {
  return (
    <section className="mt-10" data-testid="portal-security-dns-threats">
      <h2>Blocked DNS threats</h2>
      <p>Queries your DNS filter blocked for a threat category, on a machine we can match. Unmatched queries stay with your IT team.</p>
      {events.length === 0 ? (
        <EmptyState title="No blocked threats to show">Nothing matched a managed device in the events we hold.</EmptyState>
      ) : (
        <ul>
          {events.map((event) => (
            <li key={event.id} data-testid={`portal-security-dns-threat-${event.id}`}>
              {event.hostname} · {event.category} · {event.domain}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
