/**
 * Sage processing-fee cash entry. Sage has no QuickBooks-style sales receipt
 * item path. The closest documented object is an other payment posted to a
 * ledger account, bank account, and tax rate. OTHER_RECEIPT / OTHER_PAYMENT
 * are used only when GET /transaction_types returns those ids.
 */
import { AccountingProviderError } from './accountingProviderError';
import { sageApiWrite, sageListAll, type SageCallContext } from './sageHttp';
import { adoptFeeEntry, feeEntryError, feeEntryMarker, findFeeEntry, validateFeeEntry } from './accountingFeeEntry';
import type { AccountingFeeEntryHooks, AccountingFeeEntryPayload, RemoteRef } from './types';

interface SageOtherPayment {
  id?: string; reference?: string; total_amount?: number; deleted_at?: string | null; updated_at?: string;
  contact?: { id?: string }; currency?: { id?: string };
}

async function requireType(ctx: SageCallContext, id: string): Promise<string> {
  const listed = await sageListAll<{ id?: string }>(ctx, 'transaction_types', 'Sage transaction type list');
  if (listed.items.some((row) => row.id === id)) return id;
  throw feeEntryError('sage', `Sage did not list ${id} as a transaction type`);
}

export async function postSageFeeEntry(ctx: SageCallContext, entry: AccountingFeeEntryPayload, _hooks: AccountingFeeEntryHooks = {}): Promise<RemoteRef> {
  validateFeeEntry('sage', entry);
  if (!entry.bankAccountRef || !entry.exemptTaxCodeRef) {
    throw feeEntryError('sage', 'Choose a payment account and exempt tax code for processing fees');
  }
  const marker = feeEntryMarker(entry).slice(0, 25);
  const type = await requireType(ctx, entry.direction === 'receipt' ? 'OTHER_RECEIPT' : 'OTHER_PAYMENT');
  const adopted = await findFeeEntry('sage', entry, async () => {
    const listed = await sageListAll<SageOtherPayment>(ctx, 'other_payments', 'Sage fee lookup', { search: marker });
    return adoptFeeEntry('sage', entry, listed.items.filter((row) => row.reference === marker).map((row) => ({
      id: row.id ?? '',
      marker: row.reference ?? '',
      amount: typeof row.total_amount === 'number' ? row.total_amount.toFixed(2) : '',
      customerId: row.contact?.id ?? '',
      currency: row.currency?.id ?? '',
      remoteVersion: row.updated_at,
      deleted: !!row.deleted_at,
    })));
  });
  if (adopted) return adopted;
  const created = await sageApiWrite<SageOtherPayment>(ctx, 'POST', 'other_payments', {
    other_payment: {
      transaction_type_id: type,
      contact_id: entry.remoteCustomerId,
      bank_account_id: entry.bankAccountRef,
      date: entry.txnDate,
      total_amount: Number(entry.amount),
      reference: marker,
      payment_lines: [{
        ledger_account_id: entry.incomeRef,
        total_amount: Number(entry.amount),
        tax_rate_id: entry.exemptTaxCodeRef,
        details: 'Payment processing fee',
      }],
    },
  }, 'Sage fee create');
  if (!created?.id) throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation: 'Sage fee create', message: 'Sage fee create returned no payment' });
  return { id: created.id, ...(created.updated_at ? { remoteVersion: created.updated_at } : {}) };
}
