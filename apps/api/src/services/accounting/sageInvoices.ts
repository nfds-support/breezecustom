/**
 * Sage sales invoices. Notes hold the adoption key `breeze:<invoiceId>`
 * because the invoice reference is capped at 25 characters. Void is
 * DELETE /sales_invoices/{key}, which Sage documents as "Voids a Sales Invoice".
 */
import { capWithSuffix } from './accountingLineDescription';
import { AccountingProviderError } from './accountingProviderError';
import { allocateInvoiceTax, isZeroAmount } from './accountingTaxAllocation';
import { sageApiGet, sageApiWrite, sageListAll, sageQuery, type SageCallContext } from './sageHttp';
import { getSageItem } from './sageItems';
import type { AccountingConnection } from './accountingConnectionService';
import type {
  AccountingInvoiceLineMapping, AccountingInvoicePayload, AccountingInvoicePreflightRefusal,
  InvoicePushResult, InvoiceVoidResult,
} from './types';

export const SAGE_INVOICE_NOTE_PREFIX = 'breeze:';
const SETTINGS_HOME = 'Integrations → Accounting → Sage';

interface SageInvoice {
  id?: string; invoice_number?: string; reference?: string; notes?: string; updated_at?: string;
  tax_amount?: number; total_amount?: number; deleted_at?: string | null;
  status?: { id?: string };
}

export function sageInvoiceNote(invoiceId: string): string {
  return `${SAGE_INVOICE_NOTE_PREFIX}${invoiceId}`;
}

function taxedFlags(invoice: Pick<AccountingInvoicePayload, 'taxTotal' | 'lines'>): boolean[] {
  const invoiceTaxed = !isZeroAmount(invoice.taxTotal);
  return invoice.lines.map((line) => line.taxable && invoiceTaxed);
}

export function sageInvoicePreflight(
  conn: Pick<AccountingConnection, 'defaultIncomeAccountRef' | 'defaultTaxCodeRef' | 'defaultExemptTaxCodeRef'>,
  invoice: Pick<AccountingInvoicePayload, 'currencyCode' | 'taxTotal' | 'lines'>,
): AccountingInvoicePreflightRefusal | null {
  const taxed = taxedFlags(invoice);
  const shares = allocateInvoiceTax(invoice.taxTotal, invoice.lines.map((line, i) => ({ lineTotal: line.lineTotal, taxed: taxed[i]! })), invoice.currencyCode);
  if (!shares) {
    return { reason: 'totals', message: 'This invoice records tax that Sage cannot place on a line. Review the invoice lines and tax, then push again.' };
  }
  const missing: string[] = [];
  if (!conn.defaultIncomeAccountRef) missing.push('a sales ledger account');
  if (taxed.some(Boolean) && !conn.defaultTaxCodeRef) missing.push('a tax rate for taxable lines');
  if (taxed.some((flag) => !flag) && !conn.defaultExemptTaxCodeRef) missing.push('a tax rate for non-taxable lines');
  return missing.length ? { reason: 'settings', message: `Choose ${missing.join(' and ')} in ${SETTINGS_HOME}, then push again` } : null;
}

function money(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : null;
}

async function catalogRef(ctx: SageCallContext, remoteId: string | undefined): Promise<Record<string, string>> {
  if (!remoteId) return {};
  const item = await getSageItem(ctx, remoteId);
  if (item?.type === 'Service') return { service_id: remoteId };
  return { product_id: remoteId };
}

async function buildBody(
  ctx: SageCallContext,
  conn: AccountingConnection,
  invoice: AccountingInvoicePayload,
  lineMappings: readonly AccountingInvoiceLineMapping[],
  includeNumber: boolean,
): Promise<Record<string, unknown>> {
  const taxed = taxedFlags(invoice);
  const shares = allocateInvoiceTax(invoice.taxTotal, invoice.lines.map((line, i) => ({ lineTotal: line.lineTotal, taxed: taxed[i]! })), invoice.currencyCode) ?? invoice.lines.map(() => '0.00');
  const byLine = new Map(lineMappings.map((row) => [row.invoiceLineId, row.remoteItemRef]));
  const invoiceLines = [];
  for (const [index, line] of invoice.lines.entries()) {
    const remote = byLine.get(line.invoiceLineId);
    const description = capWithSuffix(line.description, line.descriptionSuffix ?? '', 2000);
    invoiceLines.push({
      description: line.serviceDate ? `${description} (${line.serviceDate})` : description,
      ledger_account_id: conn.defaultIncomeAccountRef,
      quantity: Number(line.quantity),
      unit_price: Number(line.unitPrice),
      tax_rate_id: taxed[index] ? conn.defaultTaxCodeRef : conn.defaultExemptTaxCodeRef,
      tax_amount: Number(shares[index]),
      ...(await catalogRef(ctx, remote?.id)),
    });
  }
  return {
    sales_invoice: {
      contact_id: invoice.customerRef.id,
      date: invoice.txnDate,
      ...(invoice.dueDate ? { due_date: invoice.dueDate } : {}),
      ...(includeNumber && invoice.docNumber ? { invoice_number: invoice.docNumber.slice(0, 25) } : {}),
      reference: (invoice.docNumber ?? invoice.invoiceId).slice(0, 25),
      notes: sageInvoiceNote(invoice.invoiceId),
      currency_id: invoice.currencyCode,
      invoice_lines: invoiceLines,
    },
  };
}

function pushResult(invoice: SageInvoice): InvoicePushResult {
  if (!invoice.id) {
    throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation: 'Sage invoice push', message: 'Sage invoice push returned no invoice' });
  }
  return {
    id: invoice.id,
    ...(invoice.updated_at ? { remoteVersion: invoice.updated_at } : {}),
    ...(invoice.invoice_number ? { docNumber: invoice.invoice_number } : {}),
    remoteTaxTotal: money(invoice.tax_amount),
    remoteTotal: money(invoice.total_amount),
  };
}

export async function findPushedSageInvoice(ctx: SageCallContext, invoiceId: string): Promise<{ id: string; remoteVersion?: string } | null> {
  const note = sageInvoiceNote(invoiceId);
  const listed = await sageListAll<SageInvoice>(ctx, 'sales_invoices', 'Sage invoice adoption', { search: invoiceId });
  const hits = listed.items.filter((row) => row.notes === note && !row.deleted_at);
  if (hits.length > 1) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'Sage invoice adoption', message: 'Sage invoice adoption is ambiguous' });
  }
  const hit = hits[0];
  return hit?.id ? { id: hit.id, ...(hit.updated_at ? { remoteVersion: hit.updated_at } : {}) } : null;
}

export async function pushSageInvoice(
  ctx: SageCallContext,
  conn: AccountingConnection,
  invoice: AccountingInvoicePayload,
  lineMappings: readonly AccountingInvoiceLineMapping[],
): Promise<InvoicePushResult> {
  const existingId = invoice.mapping?.remoteEntityId;
  if (existingId) {
    const updated = await sageApiWrite<SageInvoice>(ctx, 'PUT', `sales_invoices/${encodeURIComponent(existingId)}`, await buildBody(ctx, conn, invoice, lineMappings, false), 'Sage invoice update');
    return pushResult(updated);
  }
  const adopted = await findPushedSageInvoice(ctx, invoice.invoiceId);
  if (adopted) {
    const updated = await sageApiWrite<SageInvoice>(ctx, 'PUT', `sales_invoices/${encodeURIComponent(adopted.id)}`, await buildBody(ctx, conn, invoice, lineMappings, false), 'Sage invoice update');
    return pushResult(updated);
  }
  try {
    const created = await sageApiWrite<SageInvoice>(ctx, 'POST', 'sales_invoices', await buildBody(ctx, conn, invoice, lineMappings, true), 'Sage invoice create');
    return pushResult(created);
  } catch (err) {
    if (!(err instanceof AccountingProviderError) || err.kind !== 'validation') throw err;
    const again = await findPushedSageInvoice(ctx, invoice.invoiceId);
    if (again) return { id: again.id, remoteVersion: again.remoteVersion, remoteTaxTotal: null, remoteTotal: null };
    const created = await sageApiWrite<SageInvoice>(ctx, 'POST', 'sales_invoices', await buildBody(ctx, conn, invoice, lineMappings, false), 'Sage invoice create');
    return pushResult(created);
  }
}

export async function voidSageInvoice(ctx: SageCallContext, remoteInvoiceId: string | null): Promise<InvoiceVoidResult> {
  if (!remoteInvoiceId) return { remoteVersion: null };
  try {
    const voided = await sageApiWrite<SageInvoice>(ctx, 'DELETE', `sales_invoices/${encodeURIComponent(remoteInvoiceId)}${sageQuery({ void_reason: 'Voided in Breeze' })}`, undefined, 'Sage invoice void');
    return { remoteVersion: voided?.updated_at ?? null };
  } catch (err) {
    if (err instanceof AccountingProviderError && err.kind === 'not_found') return { remoteVersion: null };
    throw err;
  }
}

export async function readSageInvoice(ctx: SageCallContext, id: string): Promise<SageInvoice | null> {
  try {
    return await sageApiGet<SageInvoice>(ctx, `sales_invoices/${encodeURIComponent(id)}${sageQuery({ attributes: 'all' })}`, 'Sage invoice read');
  } catch (err) {
    if (err instanceof AccountingProviderError && err.kind === 'not_found') return null;
    throw err;
  }
}
