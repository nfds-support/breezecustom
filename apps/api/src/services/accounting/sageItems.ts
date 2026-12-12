/**
 * Sage catalog items. Service items are Sage services; hardware and software
 * are Sage products (non-stock). Adoption key is item_code: a short hash of
 * the Breeze catalog item id, because Sage's public product schema does not
 * publish a separate external-id field.
 */
import { createHash } from 'node:crypto';
import { AccountingProviderError } from './accountingProviderError';
import { sageApiGet, sageApiWrite, sageListAll, sageQuery, type SageCallContext } from './sageHttp';
import type { AccountingEntityMapping, AccountingItemPayload, RemoteItem, RemoteRef } from './types';

interface SageCatalogItem {
  id?: string; item_code?: string; description?: string; active?: boolean; updated_at?: string;
  sales_prices?: Array<{ price?: number }>; sales_rates?: Array<{ rate?: number }>;
  catalog_item_type?: { id?: string };
}

export function sageItemCode(catalogItemId: string): string {
  return createHash('sha256').update(catalogItemId).digest('hex').slice(0, 20);
}

function priceOf(item: SageCatalogItem): number | undefined {
  const price = item.sales_prices?.[0]?.price ?? item.sales_rates?.[0]?.rate;
  return typeof price === 'number' ? price : undefined;
}

export function toRemoteItem(item: SageCatalogItem, type: 'Service' | 'NonInventory'): RemoteItem | null {
  if (!item.id) return null;
  return {
    id: item.id,
    displayName: item.description?.trim() || item.item_code || item.id,
    ...(item.item_code ? { sku: item.item_code } : {}),
    ...(item.description ? { description: item.description } : {}),
    type,
    ...(priceOf(item) !== undefined ? { unitPrice: priceOf(item) } : {}),
    active: item.active !== false,
    ...(item.updated_at ? { remoteVersion: item.updated_at } : {}),
  };
}

export async function listSageItems(ctx: SageCallContext, query?: string): Promise<RemoteItem[]> {
  const extra = query?.trim() ? { search: query.trim() } : {};
  const products = await sageListAll<SageCatalogItem>(ctx, 'products', 'Sage product list', extra);
  const services = await sageListAll<SageCatalogItem>(ctx, 'services', 'Sage service list', extra);
  if (products.overflowed || services.overflowed) {
    throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation: 'Sage item list', message: 'Sage item list exceeded the page guard' });
  }
  return [
    ...products.items.map((item) => toRemoteItem(item, 'NonInventory')),
    ...services.items.map((item) => toRemoteItem(item, 'Service')),
  ].filter((item): item is RemoteItem => !!item);
}

export async function getSageItem(ctx: SageCallContext, id: string): Promise<RemoteItem | null> {
  for (const [path, type] of [['products', 'NonInventory'], ['services', 'Service']] as const) {
    try {
      const body = await sageApiGet<SageCatalogItem>(ctx, `${path}/${encodeURIComponent(id)}${sageQuery({ attributes: 'all' })}`, 'Sage item read');
      const mapped = toRemoteItem(body, type);
      if (mapped) return mapped;
    } catch (err) {
      if (err instanceof AccountingProviderError && err.kind === 'not_found') continue;
      throw err;
    }
  }
  return null;
}

function itemBody(item: AccountingItemPayload, tax: { taxCodeRef: string | null; exemptTaxCodeRef: string | null }, code: string | undefined): Record<string, unknown> {
  const description = item.name.replace(/\s+/g, ' ').trim() || item.description || 'Item';
  const taxRate = item.taxable ? tax.taxCodeRef : tax.exemptTaxCodeRef;
  const common = {
    description: description.slice(0, 255),
    ...(code ? { item_code: code } : {}),
    ...(item.description ? { notes: item.description.slice(0, 4000) } : {}),
    ...(item.incomeAccountRef ? { sales_ledger_account_id: item.incomeAccountRef } : {}),
    ...(taxRate ? { sales_tax_rate_id: taxRate } : {}),
    active: item.active,
  };
  if (item.type === 'Service') {
    return { service: { ...common, sales_rates: [{ rate_name: 'Rate', rate: Number(item.unitPrice), rate_includes_tax: false }] } };
  }
  return { product: { ...common, sales_prices: [{ price_name: 'Sales Price', price: Number(item.unitPrice), price_includes_tax: false }] } };
}

function pathFor(type: AccountingItemPayload['type']): 'services' | 'products' {
  return type === 'Service' ? 'services' : 'products';
}

function toRef(item: SageCatalogItem, operation: string): RemoteRef {
  if (!item.id) throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation, message: `${operation} returned no item` });
  return { id: item.id, ...(item.updated_at ? { remoteVersion: item.updated_at } : {}) };
}

async function findByCode(ctx: SageCallContext, code: string, type: AccountingItemPayload['type']): Promise<SageCatalogItem | null> {
  const listed = await sageListAll<SageCatalogItem>(ctx, pathFor(type), 'Sage item adoption', { search: code });
  const hits = listed.items.filter((item) => item.item_code === code);
  if (hits.length > 1) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'Sage item adoption', message: 'Sage item adoption is ambiguous' });
  }
  return hits[0] ?? null;
}

export async function upsertSageItem(
  ctx: SageCallContext,
  item: AccountingItemPayload,
  mapping: AccountingEntityMapping | null,
  tax: { taxCodeRef: string | null; exemptTaxCodeRef: string | null },
): Promise<RemoteRef> {
  const path = pathFor(item.type);
  if (mapping?.remoteEntityId) {
    const updated = await sageApiWrite<SageCatalogItem>(ctx, 'PUT', `${path}/${encodeURIComponent(mapping.remoteEntityId)}`, itemBody(item, tax, undefined), 'Sage item update');
    return toRef(updated, 'Sage item update');
  }
  const code = sageItemCode(item.catalogItemId);
  const existing = await findByCode(ctx, code, item.type);
  if (existing?.id) {
    const updated = await sageApiWrite<SageCatalogItem>(ctx, 'PUT', `${path}/${encodeURIComponent(existing.id)}`, itemBody(item, tax, undefined), 'Sage item update');
    return toRef(updated, 'Sage item update');
  }
  const created = await sageApiWrite<SageCatalogItem>(ctx, 'POST', path, itemBody(item, tax, code), 'Sage item create');
  return toRef(created, 'Sage item create');
}
