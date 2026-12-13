import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/shared/PageHeader';
import { EmptyState } from '@/components/shared/EmptyState';
import { ActionError, runAction } from '@/lib/runAction';
import { showToast } from '@/components/shared/Toast';
import { formatCurrency } from '@/lib/i18n/format';
import { usePermissions } from '@/lib/permissions';
import { useHashState } from '@/lib/useHashState';
import { useLatest, type OrgFetch } from './orgRecordFetch';

const COLUMNS = ['recommended', 'q1', 'q2', 'q3', 'q4', 'implemented'] as const;
type Column = (typeof COLUMNS)[number];

type Card = {
  id: string;
  title: string;
  body: string;
  column: Column;
  sortOrder: number;
  amount: string | null;
  currencyCode: string | null;
  portalVisible: boolean;
  quoteId: string | null;
  ticketId: string | null;
  solutionId: string | null;
  quote: { id: string; quoteNumber: string | null; title: string | null; status: string; proposalPath: string | null } | null;
  ticket: { id: string; subject: string; ticketNumber: string } | null;
  solution: { id: string; name: string } | null;
  offerImplemented: boolean;
};

type Review = {
  id: string;
  calendarYear: number;
  quarter: number;
  narrative: string;
  status: 'draft' | 'published';
  cardIds: string[];
  reportRuns: Array<{ id: string; name: string; type: string }>;
};

type Board = { cards: Card[]; reviews: Review[] };
type Options = {
  quotes: Array<{ id: string; quoteNumber: string | null; title: string | null; status: string }>;
  tickets: Array<{ id: string; subject: string; ticketNumber: string }>;
  solutions: Array<{ id: string; name: string }>;
  reportRuns: Array<{ id: string; name: string; type: string }>;
};

function cardIdFromHash(hash: string): string | null {
  const [tab, id] = hash.replace(/^#/, '').split('/');
  return tab === 'roadmap' && id ? id : null;
}

export default function OrgRoadmapTab({ orgId, orgFetch }: { orgId: string; orgFetch: OrgFetch }) {
  const { t } = useTranslation('organizations');
  const { can } = usePermissions();
  const canWrite = can('organizations', 'write');
  const tr = useCallback((key: string, vars?: Record<string, unknown>) => t(/* i18n-dynamic */ `orgRecord.roadmap.${key}`, vars), [t]);
  const [board, setBoard] = useState<Board | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [failed, setFailed] = useState(false);
  const [selectedId, setSelectedId] = useHashState<string | null>(null, (hash) => cardIdFromHash(hash) ?? undefined);
  const latest = useLatest<Board | null>();

  const load = useCallback(async () => {
    const result = await latest.run((async () => {
      const res = await orgFetch(`/orgs/${orgId}/roadmap`);
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json() as { data: Board };
      const opt = await orgFetch(`/orgs/${orgId}/roadmap/link-options`);
      if (opt.ok) setOptions((await opt.json() as { data: Options }).data);
      return body.data;
    })().catch(() => null));
    if (result === undefined) return;
    if (!result) setFailed(true);
    else { setFailed(false); setBoard(result); }
  }, [latest, orgFetch, orgId]);

  useEffect(() => { void load(); }, [load]);

  const selected = board?.cards.find((c) => c.id === selectedId) ?? null;

  const selectCard = (id: string | null) => {
    window.location.hash = id ? `roadmap/${id}` : 'roadmap';
    setSelectedId(id);
  };

  const mutate = async (request: () => Promise<Response>, ok: string) => {
    try {
      await runAction({ request, errorFallback: tr('errors.save'), successMessage: ok });
      await load();
    } catch (err) {
      if (err instanceof ActionError && err.status === 401) return;
      if (!(err instanceof ActionError)) showToast({ type: 'error', message: tr('errors.save') });
    }
  };

  const grouped = useMemo(() => {
    const map = Object.fromEntries(COLUMNS.map((c) => [c, [] as Card[]])) as Record<Column, Card[]>;
    for (const card of board?.cards ?? []) map[card.column]?.push(card);
    return map;
  }, [board]);

  if (failed) return <p data-testid="org-roadmap-error">{tr('errors.load')}</p>;
  if (!board) return <p>{tr('loading')}</p>;

  return (
    <div data-testid="org-roadmap-tab" className="space-y-5">
      <PageHeader title={tr('title')} description={tr('subtitle')} actions={canWrite ? (
        <button type="button" className="rounded-md border px-3 py-1.5 text-sm" data-testid="org-roadmap-new" onClick={() => selectCard('new')}>
          {tr('newCard')}
        </button>
      ) : null} />

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {COLUMNS.map((column) => (
          <section key={column} className="rounded-md border p-3" data-testid={`org-roadmap-column-${column}`}>
            <h3 className="text-sm font-semibold">{tr(`columns.${column}`)}</h3>
            {grouped[column].length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{tr('emptyColumn')}</p> : (
              <ul className="mt-2 space-y-2">
                {grouped[column].map((card) => (
                  <li key={card.id}>
                    <button type="button" className="w-full rounded-md border px-2 py-1.5 text-left text-sm" data-testid={`org-roadmap-card-${card.id}`} onClick={() => selectCard(card.id)}>
                      <span className="font-medium">{card.title}</span>
                      {!card.portalVisible && <span className="ml-2 text-xs text-muted-foreground">{tr('draft')}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      {(selected || selectedId === 'new') && (
        <CardForm
          card={selected}
          options={options}
          canWrite={canWrite}
          tr={tr}
          onCancel={() => selectCard(null)}
          onSave={(payload, id) => mutate(
            () => orgFetch(id ? `/orgs/${orgId}/roadmap/cards/${id}` : `/orgs/${orgId}/roadmap/cards`, {
              method: id ? 'PATCH' : 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            }),
            tr('toasts.saved'),
          )}
          onImplement={(id) => mutate(() => orgFetch(`/orgs/${orgId}/roadmap/cards/${id}/implement`, { method: 'POST' }), tr('toasts.implemented'))}
          onDelete={(id) => mutate(() => orgFetch(`/orgs/${orgId}/roadmap/cards/${id}`, { method: 'DELETE' }), tr('toasts.deleted'))}
        />
      )}

      <Reviews
        reviews={board.reviews}
        cards={board.cards}
        runs={options?.reportRuns ?? []}
        canWrite={canWrite}
        tr={tr}
        onCreate={(payload) => mutate(() => orgFetch(`/orgs/${orgId}/roadmap/reviews`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        }), tr('toasts.reviewSaved'))}
        onPublish={(id) => mutate(() => orgFetch(`/orgs/${orgId}/roadmap/reviews/${id}/publish`, { method: 'POST' }), tr('toasts.published'))}
        onSave={(id, payload) => mutate(() => orgFetch(`/orgs/${orgId}/roadmap/reviews/${id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        }), tr('toasts.reviewSaved'))}
      />
    </div>
  );
}

function CardForm({ card, options, canWrite, tr, onCancel, onSave, onImplement, onDelete }: {
  card: Card | null;
  options: Options | null;
  canWrite: boolean;
  tr: (key: string, vars?: Record<string, unknown>) => string;
  onCancel: () => void;
  onSave: (payload: Record<string, unknown>, id?: string) => Promise<void>;
  onImplement: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(card?.title ?? '');
  const [body, setBody] = useState(card?.body ?? '');
  const [column, setColumn] = useState<Column>(card?.column ?? 'recommended');
  const [sortOrder, setSortOrder] = useState(card?.sortOrder ?? 0);
  const [amount, setAmount] = useState(card?.amount ?? '');
  const [currencyCode, setCurrencyCode] = useState(card?.currencyCode ?? '');
  const [portalVisible, setPortalVisible] = useState(card?.portalVisible ?? false);
  const [quoteId, setQuoteId] = useState(card?.quoteId ?? '');
  const [ticketId, setTicketId] = useState(card?.ticketId ?? '');
  const [solutionId, setSolutionId] = useState(card?.solutionId ?? '');

  useEffect(() => {
    setTitle(card?.title ?? '');
    setBody(card?.body ?? '');
    setColumn(card?.column ?? 'recommended');
    setSortOrder(card?.sortOrder ?? 0);
    setAmount(card?.amount ?? '');
    setCurrencyCode(card?.currencyCode ?? '');
    setPortalVisible(card?.portalVisible ?? false);
    setQuoteId(card?.quoteId ?? '');
    setTicketId(card?.ticketId ?? '');
    setSolutionId(card?.solutionId ?? '');
  }, [card]);

  return (
    <form className="space-y-3 rounded-md border p-4" data-testid="org-roadmap-card-form" onSubmit={(e) => {
      e.preventDefault();
      void onSave({
        title, body, column, sortOrder: Number(sortOrder), portalVisible,
        amount: amount || null, currencyCode: currencyCode || null,
        quoteId: quoteId || null, ticketId: ticketId || null, solutionId: solutionId || null,
      }, card?.id);
    }}>
      <label className="block text-sm">{tr('fields.title')}<input className="mt-1 w-full rounded-md border px-2 py-1" value={title} onChange={(e) => setTitle(e.target.value)} required disabled={!canWrite} /></label>
      <label className="block text-sm">{tr('fields.body')}<textarea className="mt-1 w-full rounded-md border px-2 py-1" value={body} onChange={(e) => setBody(e.target.value)} disabled={!canWrite} /></label>
      <label className="block text-sm">{tr('fields.column')}
        <select className="mt-1 w-full rounded-md border px-2 py-1" data-testid="org-roadmap-column" value={column} onChange={(e) => setColumn(e.target.value as Column)} disabled={!canWrite}>
          {COLUMNS.map((c) => <option key={c} value={c}>{tr(`columns.${c}`)}</option>)}
        </select>
      </label>
      <label className="block text-sm">{tr('fields.sortOrder')}<input type="number" min={0} className="mt-1 w-full rounded-md border px-2 py-1" value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} disabled={!canWrite} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">{tr('fields.amount')}<input className="mt-1 w-full rounded-md border px-2 py-1" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={!canWrite} /></label>
        <label className="block text-sm">{tr('fields.currency')}<input className="mt-1 w-full rounded-md border px-2 py-1" value={currencyCode} onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())} maxLength={3} disabled={!canWrite} /></label>
      </div>
      {card?.amount && card.currencyCode && <p className="text-sm text-muted-foreground">{formatCurrency(Number(card.amount), card.currencyCode)}</p>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={portalVisible} onChange={(e) => setPortalVisible(e.target.checked)} disabled={!canWrite} />{tr('fields.portalVisible')}</label>
      <label className="block text-sm">{tr('fields.quote')}
        <select className="mt-1 w-full rounded-md border px-2 py-1" value={quoteId} onChange={(e) => setQuoteId(e.target.value)} disabled={!canWrite}>
          <option value="">{tr('fields.none')}</option>
          {(options?.quotes ?? []).map((q) => <option key={q.id} value={q.id}>{q.quoteNumber ?? q.title ?? q.id} · {q.status}</option>)}
        </select>
      </label>
      {card?.quote && card.quote.status !== 'draft' && (
        <a className="text-sm underline" href={`/billing/quotes/${card.quote.id}`}>{tr('openQuote')}</a>
      )}
      {card?.quote?.status === 'draft' && <p className="text-sm text-muted-foreground">{tr('draftQuote')}</p>}
      {card?.offerImplemented && canWrite && (
        <button type="button" className="rounded-md border px-3 py-1.5 text-sm" data-testid="org-roadmap-offer-implemented" onClick={() => void onImplement(card.id)}>
          {tr('offerImplemented')}
        </button>
      )}
      <label className="block text-sm">{tr('fields.ticket')}
        <select className="mt-1 w-full rounded-md border px-2 py-1" value={ticketId} onChange={(e) => setTicketId(e.target.value)} disabled={!canWrite}>
          <option value="">{tr('fields.none')}</option>
          {(options?.tickets ?? []).map((ticket) => <option key={ticket.id} value={ticket.id}>{ticket.ticketNumber} · {ticket.subject}</option>)}
        </select>
      </label>
      <label className="block text-sm">{tr('fields.solution')}
        <select className="mt-1 w-full rounded-md border px-2 py-1" value={solutionId} onChange={(e) => setSolutionId(e.target.value)} disabled={!canWrite}>
          <option value="">{tr('fields.none')}</option>
          {(options?.solutions ?? []).map((solution) => <option key={solution.id} value={solution.id}>{solution.name}</option>)}
        </select>
      </label>
      <div className="flex gap-2">
        {canWrite && <button type="submit" className="rounded-md border px-3 py-1.5 text-sm">{tr('save')}</button>}
        <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={onCancel}>{tr('close')}</button>
        {canWrite && card && <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={() => void onDelete(card.id)}>{tr('delete')}</button>}
      </div>
    </form>
  );
}

function Reviews({ reviews, cards, runs, canWrite, tr, onCreate, onPublish, onSave }: {
  reviews: Review[];
  cards: Card[];
  runs: Array<{ id: string; name: string }>;
  canWrite: boolean;
  tr: (key: string, vars?: Record<string, unknown>) => string;
  onCreate: (payload: Record<string, unknown>) => Promise<void>;
  onPublish: (id: string) => Promise<void>;
  onSave: (id: string, payload: Record<string, unknown>) => Promise<void>;
}) {
  const year = new Date().getFullYear();
  const [calendarYear, setCalendarYear] = useState(year);
  const [quarter, setQuarter] = useState(Math.floor(new Date().getMonth() / 3) + 1);
  const [narrative, setNarrative] = useState('');
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [reportRunIds, setReportRunIds] = useState<string[]>([]);

  return (
    <section className="space-y-3" data-testid="org-roadmap-reviews">
      <h3 className="text-sm font-semibold">{tr('reviews')}</h3>
      {reviews.length === 0 && <EmptyState size="sm" title={tr('noReviews')} />}
      <ul className="space-y-2">
        {reviews.map((review) => (
          <li key={review.id} className="rounded-md border p-3 text-sm" data-testid={`org-roadmap-review-${review.id}`}>
            <p className="font-medium">{review.calendarYear} Q{review.quarter} · {review.status === 'published' ? tr('published') : tr('reviewDraft')}</p>
            <p className="mt-1 whitespace-pre-wrap">{review.narrative}</p>
            {review.status === 'draft' && canWrite && (
              <DraftReviewEditor review={review} cards={cards} runs={runs} tr={tr} onSave={onSave} onPublish={onPublish} />
            )}
          </li>
        ))}
      </ul>
      {canWrite && (
        <form className="space-y-2 rounded-md border p-3" onSubmit={(e) => {
          e.preventDefault();
          void onCreate({ calendarYear, quarter, narrative, cardIds, reportRunIds });
        }}>
          <label className="block text-sm">{tr('fields.year')}<input type="number" className="mt-1 w-full rounded-md border px-2 py-1" value={calendarYear} onChange={(e) => setCalendarYear(Number(e.target.value))} /></label>
          <label className="block text-sm">{tr('fields.quarter')}
            <select className="mt-1 w-full rounded-md border px-2 py-1" value={quarter} onChange={(e) => setQuarter(Number(e.target.value))}>
              {[1, 2, 3, 4].map((q) => <option key={q} value={q}>Q{q}</option>)}
            </select>
          </label>
          <label className="block text-sm">{tr('fields.narrative')}<textarea className="mt-1 w-full rounded-md border px-2 py-1" value={narrative} onChange={(e) => setNarrative(e.target.value)} /></label>
          <fieldset className="text-sm"><legend>{tr('fields.citedCards')}</legend>
            {cards.map((card) => (
              <label key={card.id} className="mt-1 flex items-center gap-2">
                <input type="checkbox" checked={cardIds.includes(card.id)} onChange={(e) => setCardIds(e.target.checked ? [...cardIds, card.id] : cardIds.filter((id) => id !== card.id))} />
                {card.title}
              </label>
            ))}
          </fieldset>
          <fieldset className="text-sm"><legend>{tr('fields.citedRuns')}</legend>
            {runs.map((run) => (
              <label key={run.id} className="mt-1 flex items-center gap-2">
                <input type="checkbox" checked={reportRunIds.includes(run.id)} onChange={(e) => setReportRunIds(e.target.checked ? [...reportRunIds, run.id] : reportRunIds.filter((id) => id !== run.id))} />
                {run.name}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="rounded-md border px-3 py-1.5 text-sm">{tr('saveReview')}</button>
        </form>
      )}
    </section>
  );
}

function DraftReviewEditor({ review, cards, runs, tr, onSave, onPublish }: {
  review: Review;
  cards: Card[];
  runs: Array<{ id: string; name: string }>;
  tr: (key: string, vars?: Record<string, unknown>) => string;
  onSave: (id: string, payload: Record<string, unknown>) => Promise<void>;
  onPublish: (id: string) => Promise<void>;
}) {
  const [narrative, setNarrative] = useState(review.narrative);
  const [cardIds, setCardIds] = useState(review.cardIds);
  const [reportRunIds, setReportRunIds] = useState(review.reportRuns.map((run) => run.id));
  return (
    <div className="mt-2 space-y-2">
      <label className="block text-sm">{tr('fields.narrative')}
        <textarea className="mt-1 w-full rounded-md border px-2 py-1" value={narrative} onChange={(e) => setNarrative(e.target.value)} />
      </label>
      <fieldset className="text-sm"><legend>{tr('fields.citedCards')}</legend>
        {cards.map((card) => (
          <label key={card.id} className="mt-1 flex items-center gap-2">
            <input type="checkbox" checked={cardIds.includes(card.id)} onChange={(e) => setCardIds(e.target.checked ? [...cardIds, card.id] : cardIds.filter((id) => id !== card.id))} />
            {card.title}
          </label>
        ))}
      </fieldset>
      <fieldset className="text-sm"><legend>{tr('fields.citedRuns')}</legend>
        {runs.map((run) => (
          <label key={run.id} className="mt-1 flex items-center gap-2">
            <input type="checkbox" checked={reportRunIds.includes(run.id)} onChange={(e) => setReportRunIds(e.target.checked ? [...reportRunIds, run.id] : reportRunIds.filter((id) => id !== run.id))} />
            {run.name}
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <button type="button" className="rounded-md border px-3 py-1 text-sm" data-testid={`org-roadmap-save-review-${review.id}`} onClick={() => void onSave(review.id, { narrative, cardIds, reportRunIds })}>{tr('saveReview')}</button>
        <button type="button" className="rounded-md border px-3 py-1 text-sm" data-testid={`org-roadmap-publish-${review.id}`} onClick={() => void onPublish(review.id)}>{tr('publish')}</button>
      </div>
    </div>
  );
}
