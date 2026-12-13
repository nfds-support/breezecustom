import { useEffect, useState } from 'react';
import { withBase } from '../../lib/basePath';
import { portalApi } from '../../lib/api';
import { EmptyState, ErrorNotice, PageHeader } from './ui';

const TABS = ['tickets', 'infrastructure', 'security', 'billing', 'docs', 'releases', 'notices'] as const;
type Tab = typeof TABS[number];

function currentTab(): Tab {
  const hash = window.location.hash.replace(/^#/, '');
  return (TABS as readonly string[]).includes(hash) ? hash as Tab : 'tickets';
}

export function SolutionDetail({ solutionId, solution }: {
  solutionId: string;
  solution: { name: string; summary?: string | null; hostingNote?: string | null; hostNote?: string };
}) {
  const [tab, setTab] = useState<Tab>('tickets');
  const [rows, setRows] = useState<unknown>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const sync = () => setTab(currentTab());
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError(false);
    const load = async () => {
      const response = tab === 'tickets' ? await portalApi.getSolutionTickets(solutionId)
        : tab === 'infrastructure' ? await portalApi.getSolutionInfrastructure(solutionId)
        : tab === 'security' ? await portalApi.getSolutionDnsThreats(solutionId)
        : tab === 'billing' ? await portalApi.getSolutionBilling(solutionId)
        : tab === 'docs' ? await portalApi.getSolutionDocs(solutionId)
        : tab === 'releases' ? await portalApi.getSolutionReleases(solutionId)
        : await portalApi.getSolutionNotices(solutionId);
      if (cancelled) return;
      if (!response.data) {
        setError(true);
        return;
      }
      setRows(response.data);
    };
    void load();
    return () => { cancelled = true; };
  }, [solutionId, tab]);

  return (
    <div data-testid="portal-solution-detail">
      <PageHeader title={solution.name} lede={solution.summary ?? 'Tickets, hosts, billing, documentation, releases, and notices.'} />
      {solution.hostingNote ? <p data-testid="portal-solution-hosting">{solution.hostingNote}</p> : null}
      <p data-testid="portal-solution-host-note">{solution.hostNote}</p>
      <div role="tablist" aria-label="Solution sections">
        {TABS.map((item) => (
          <a key={item} href={`#${item}`} role="tab" aria-selected={tab === item} data-testid={`portal-solution-tab-${item}`}>
            {item}
          </a>
        ))}
      </div>
      {error ? <ErrorNotice>We couldn't load this section just now. Your IT team can help.</ErrorNotice> : null}
      {!error && rows == null ? <p>Loading…</p> : null}
      {!error && rows != null ? <SectionBody tab={tab} payload={rows} solutionId={solutionId} /> : null}
    </div>
  );
}

function SectionBody({ tab, payload, solutionId }: { tab: Tab; payload: unknown; solutionId: string }) {
  if (tab === 'tickets') {
    const data = (payload as { data?: Array<{ id: string; ticketNumber: string; subject: string; status: string }> }).data ?? [];
    if (data.length === 0) return <EmptyState title="No tickets you can see">Tickets you sent, tickets you were copied on, and tickets a client manager can see appear here.</EmptyState>;
    return (
      <ul data-testid="portal-solution-tickets">
        {data.map((ticket) => (
          <li key={ticket.id}>
            <a href={withBase(`/solutions/${solutionId}/tickets/${ticket.id}`)}>{ticket.ticketNumber} {ticket.subject}</a> {ticket.status}
          </li>
        ))}
      </ul>
    );
  }
  if (tab === 'infrastructure') {
    const body = payload as { data?: Array<{ id: string; hostname: string; status: string }>; note?: string };
    const data = body.data ?? [];
    return (
      <div data-testid="portal-solution-infrastructure">
        {body.note ? <p>{body.note}</p> : null}
        {data.length === 0 ? <EmptyState title="No live hosts">Hosts appear while the Breeze agent is reporting. A destroyed host drops off. The solution stays.</EmptyState> : (
          <ul>{data.map((device) => <li key={device.id}>{device.hostname} {device.status}</li>)}</ul>
        )}
      </div>
    );
  }
  if (tab === 'security') {
    const data = (payload as { data?: Array<{ id: string; hostname: string; domain: string; category: string }> }).data ?? [];
    if (data.length === 0) return <EmptyState title="No blocked threats on linked hosts">Only queries matched to a host linked to this solution appear here.</EmptyState>;
    return (
      <ul data-testid="portal-solution-dns-threats">
        {data.map((event) => <li key={event.id}>{event.hostname} · {event.category} · {event.domain}</li>)}
      </ul>
    );
  }
  if (tab === 'billing') {
    const body = payload as { data?: { contracts?: Array<{ id: string; name: string; billing: string }>; invoices?: Array<{ id: string; invoiceNumber: string | null; status: string; total: string }> } };
    return (
      <div data-testid="portal-solution-billing">
        <ul>{(body.data?.contracts ?? []).map((contract) => <li key={contract.id}>{contract.name} — {contract.billing === 'not_yet_billing' ? 'not yet billing' : contract.billing}</li>)}</ul>
        <ul>{(body.data?.invoices ?? []).map((invoice) => <li key={invoice.id}><a href={withBase(`/invoices/${invoice.id}`)}>{invoice.invoiceNumber ?? invoice.id}</a> {invoice.status} {invoice.total}</li>)}</ul>
      </div>
    );
  }
  if (tab === 'docs') {
    const data = (payload as { data?: Array<{ id: string; title: string; bodyHtml: string; huduUrl: string | null }> }).data ?? [];
    if (data.length === 0) return <EmptyState title="No documentation yet">Articles appear here after your IT team marks them visible.</EmptyState>;
    return (
      <div data-testid="portal-solution-docs">
        {data.map((article) => (
          <article key={article.id}>
            <h2>{article.title}</h2>
            <div className="quote-rich-text" dangerouslySetInnerHTML={{ __html: article.bodyHtml }} />
            {article.huduUrl?.startsWith('https://') ? <p><a href={article.huduUrl} rel="noreferrer">Open in Hudu</a></p> : null}
          </article>
        ))}
      </div>
    );
  }
  const data = (payload as { data?: Array<{ id: string; title: string; version?: string; kind?: string; body?: string; releaseNotes?: string }> }).data ?? [];
  return (
    <ul data-testid={`portal-solution-${tab}`}>
      {data.map((row) => (
        <li key={row.id}>
          <strong>{row.version ?? row.kind} {row.title}</strong>
          <p>{row.releaseNotes ?? row.body}</p>
        </li>
      ))}
    </ul>
  );
}
