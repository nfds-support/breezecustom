/**
 * Sage contact payments. The published payment reference is 25 characters, so
 * the 51-character Breeze payment marker cannot be stored there. The human
 * reference is truncated to 25. A lost create is not adopted from the
 * reference. Reconcile still returns the payment, without a Breeze payment id.
 *
 * transaction_type_id is taken from GET /transaction_types only when Sage
 * returns CUSTOMER_RECEIPT. The public example does not publish that id, so a
 * business whose list uses another id is refused rather than guessed.
 */
import { toMinorUnits } from '@breeze/shared';
import { AccountingProviderError } from './accountingProviderError';
import { sageApiGet, sageApiWrite, sageListAll, sageQuery, type SageCallContext } from './sageHttp';
import type { AccountingConnection } from './accountingConnectionService';
import type { AccountingPaymentPayload, ChangeSet, ChangeSetPaymentLine, PaymentDeleteResult, RemoteRef } from './types';

export const SAGE_PAYMENT_REF_MAX = 25;
const CUSTOMER_RECEIPT = 'CUSTOMER_RECEIPT';

interface SagePayment {
  id?: string; date?: string; total_amount?: number; reference?: string; updated_at?: string; deleted_at?: string | null;
  currency?: { id?: string }; transaction_type?: { id?: string };
  payment_method?: { displayed_as?: string; id?: string };
  allocated_artefacts?: Array<{ artefact?: { id?: string }; amount?: number }>;
  contact?: { id?: string };
}

export function embedSagePaymentMarker(reference: string | null, _marker: string): string {
  return (reference ?? '').trim().slice(0, SAGE_PAYMENT_REF_MAX);
}

export function extractSagePaymentMarker(_text: string | null | undefined): string | null {
  return null;
}

export function sagePaymentPreflight(conn: AccountingConnection): string | null {
  return conn.defaultPaymentAccountRef ? null : 'Choose a payment account in Integrations → Accounting → Sage before pushing payments';
}

async function requireReceiptType(ctx: SageCallContext): Promise<string> {
  const listed = await sageListAll<{ id?: string }>(ctx, 'transaction_types', 'Sage transaction type list');
  if (listed.items.some((row) => row.id === CUSTOMER_RECEIPT)) return CUSTOMER_RECEIPT;
  throw new AccountingProviderError({
    kind: 'validation', provider: 'sage', operation: 'Sage payment create',
    message: 'Sage did not list CUSTOMER_RECEIPT as a transaction type, so the payment was not created',
  });
}

export async function createSagePayment(ctx: SageCallContext, conn: AccountingConnection, payment: AccountingPaymentPayload, reference: string): Promise<RemoteRef> {
  if (!conn.defaultPaymentAccountRef) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'Sage payment create', message: 'Choose a payment account before pushing payments' });
  }
  const transactionType = await requireReceiptType(ctx);
  const created = await sageApiWrite<SagePayment>(ctx, 'POST', 'contact_payments', {
    contact_payment: {
      transaction_type_id: transactionType,
      contact_id: payment.remoteCustomerId,
      bank_account_id: conn.defaultPaymentAccountRef,
      date: payment.txnDate,
      total_amount: Number(payment.amount),
      ...(reference ? { reference: reference.slice(0, SAGE_PAYMENT_REF_MAX) } : {}),
      allocated_artefacts: [{ artefact_id: payment.remoteInvoiceId, amount: Number(payment.amount) }],
    },
  }, 'Sage payment create');
  if (!created?.id) {
    throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation: 'Sage payment create', message: 'Sage payment create returned no payment' });
  }
  return { id: created.id, ...(created.updated_at ? { remoteVersion: created.updated_at } : {}) };
}

export async function deleteSagePayment(ctx: SageCallContext, remotePaymentId: string): Promise<PaymentDeleteResult> {
  try {
    await sageApiWrite(ctx, 'DELETE', `contact_payments/${encodeURIComponent(remotePaymentId)}`, undefined, 'Sage payment delete');
    return 'deleted';
  } catch (err) {
    if (err instanceof AccountingProviderError && err.kind === 'not_found') return 'already_absent';
    throw err;
  }
}

function lineOf(payment: SagePayment, homeCurrency: string | null): ChangeSetPaymentLine | null {
  const invoiceId = payment.allocated_artefacts?.find((row) => row.artefact?.id)?.artefact?.id;
  if (!payment.id || !invoiceId || typeof payment.total_amount !== 'number') return null;
  const currency = payment.currency?.id && /^[A-Z]{3}$/.test(payment.currency.id) ? payment.currency.id : homeCurrency;
  if (!currency) return null;
  return {
    remoteInvoiceId: invoiceId,
    remotePaymentId: payment.id,
    amountMinor: toMinorUnits(payment.total_amount.toFixed(2), currency),
    currency,
    txnDate: payment.date ?? '',
    remotePaymentVersion: payment.updated_at ?? null,
    paymentMethodName: payment.payment_method?.displayed_as ?? null,
    method: 'other',
    paymentRefNum: payment.reference ?? null,
    breezePaymentId: extractSagePaymentMarker(payment.reference),
  };
}

export async function readSagePaymentChanges(ctx: SageCallContext, conn: AccountingConnection, since: Date | null): Promise<ChangeSet> {
  const cursor = new Date();
  const sinceIso = since ? new Date(since.getTime() - 5 * 60 * 1000).toISOString() : undefined;
  const payments = await sageListAll<SagePayment>(ctx, 'contact_payments', 'Sage payment changes', {
    ...(sinceIso ? { updated_or_created_since: sinceIso } : {}),
    transaction_type_id: CUSTOMER_RECEIPT,
  });
  const deleted = sinceIso
    ? await sageListAll<SagePayment>(ctx, 'contact_payments', 'Sage deleted payments', { deleted_since: sinceIso })
    : { items: [] as SagePayment[], overflowed: false };
  const invoices = await sageListAll<{ id?: string; deleted_at?: string | null; status?: { id?: string } }>(ctx, 'sales_invoices', 'Sage invoice changes', {
    ...(sinceIso ? { updated_or_created_since: sinceIso } : {}),
  });
  const deletedInvoices = sinceIso
    ? await sageListAll<{ id?: string }>(ctx, 'sales_invoices', 'Sage deleted invoices', { deleted_since: sinceIso })
    : { items: [] as Array<{ id?: string }>, overflowed: false };
  const lines: ChangeSetPaymentLine[] = [];
  const unapplied: string[] = [];
  for (const payment of payments.items) {
    if (payment.deleted_at) continue;
    const line = lineOf(payment, conn.homeCurrency);
    if (line) lines.push(line);
    else if (payment.id && !(payment.allocated_artefacts ?? []).some((row) => row.artefact?.id)) unapplied.push(payment.id);
  }
  const voided = invoices.items.filter((row) => row.id && (row.deleted_at || row.status?.id === 'VOID')).map((row) => row.id as string);
  return {
    cursor,
    payments: lines,
    deletedPayments: deleted.items.map((row) => row.id).filter((id): id is string => !!id),
    unappliedPayments: unapplied,
    deletedInvoices: [...new Set([...voided, ...deletedInvoices.items.map((row) => row.id).filter((id): id is string => !!id)])],
    overflowed: payments.overflowed || deleted.overflowed || invoices.overflowed || deletedInvoices.overflowed,
  };
}

export async function readSagePayment(ctx: SageCallContext, id: string): Promise<SagePayment | null> {
  try {
    return await sageApiGet<SagePayment>(ctx, `contact_payments/${encodeURIComponent(id)}${sageQuery({ attributes: 'all' })}`, 'Sage payment read');
  } catch (err) {
    if (err instanceof AccountingProviderError && err.kind === 'not_found') return null;
    throw err;
  }
}
