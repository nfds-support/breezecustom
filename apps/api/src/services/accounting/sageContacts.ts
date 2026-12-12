/**
 * Sage contacts. Breeze stores them as remote type Customer. Adoption key is
 * the contact reference, which Sage documents as unique, capped at 10
 * characters. `breeze:<orgId>` does not fit, so the reference is the first 10
 * hex characters of sha256(organizationId). A collision is refused.
 */
import { createHash } from 'node:crypto';
import { AccountingProviderError } from './accountingProviderError';
import { sageApiGet, sageApiWrite, sageListAll, sageQuery, type SageCallContext } from './sageHttp';
import type { AccountingCustomerPayload, AccountingEntityMapping, RemoteAddress, RemoteCustomer, RemoteRef } from './types';

interface SageAddress {
  address_line_1?: string; address_line_2?: string; city?: string; region?: string; postal_code?: string;
  country?: { id?: string } | string;
}
interface SageContact {
  id?: string; name?: string; reference?: string; tax_number?: string; notes?: string;
  contact_types?: Array<{ id?: string }>;
  main_address?: SageAddress; delivery_address?: SageAddress;
  main_contact_person?: { email?: string; telephone?: string; name?: string };
  currency?: { id?: string }; updated_at?: string; deleted_at?: string | null;
}

export function sageContactReference(organizationId: string): string {
  return createHash('sha256').update(organizationId).digest('hex').slice(0, 10);
}

function countryOf(value: SageAddress['country']): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && value.id) return value.id;
  return undefined;
}

function fromAddress(address: SageAddress | undefined): RemoteAddress | undefined {
  if (!address) return undefined;
  const out: RemoteAddress = {
    ...(address.address_line_1?.trim() ? { line1: address.address_line_1.trim() } : {}),
    ...(address.address_line_2?.trim() ? { line2: address.address_line_2.trim() } : {}),
    ...(address.city?.trim() ? { city: address.city.trim() } : {}),
    ...(address.region?.trim() ? { region: address.region.trim() } : {}),
    ...(address.postal_code?.trim() ? { postalCode: address.postal_code.trim() } : {}),
    ...(countryOf(address.country) ? { country: countryOf(address.country) } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

function toAddress(address: RemoteAddress | undefined): Record<string, string> | undefined {
  if (!address) return undefined;
  const out: Record<string, string> = {};
  if (address.line1) out.address_line_1 = address.line1.slice(0, 50);
  if (address.line2) out.address_line_2 = address.line2.slice(0, 50);
  if (address.city) out.city = address.city;
  if (address.region) out.region = address.region;
  if (address.postalCode) out.postal_code = address.postalCode;
  if (address.country) out.country_id = address.country;
  return Object.keys(out).length ? out : undefined;
}

export function toRemoteCustomer(contact: SageContact): RemoteCustomer | null {
  if (!contact.id) return null;
  const types = (contact.contact_types ?? []).map((t) => t.id);
  const customer = types.includes('CUSTOMER');
  const vendor = types.includes('VENDOR');
  return {
    id: contact.id,
    displayName: contact.name?.trim() || contact.id,
    ...(contact.main_contact_person?.email ? { email: contact.main_contact_person.email } : {}),
    ...(contact.name ? { companyName: contact.name } : {}),
    ...(contact.main_contact_person?.telephone ? { phone: contact.main_contact_person.telephone } : {}),
    ...(contact.main_contact_person?.name ? { contactName: contact.main_contact_person.name } : {}),
    ...(fromAddress(contact.main_address) ? { billAddr: fromAddress(contact.main_address) } : {}),
    ...(fromAddress(contact.delivery_address) ? { shipAddr: fromAddress(contact.delivery_address) } : {}),
    active: !contact.deleted_at,
    ...(contact.updated_at ? { remoteVersion: contact.updated_at } : {}),
    ...(contact.currency?.id && /^[A-Z]{3}$/.test(contact.currency.id) ? { currencyCode: contact.currency.id } : {}),
    ...(vendor && !customer ? { supplierOnly: true } : {}),
  };
}

export async function listSageContacts(ctx: SageCallContext, query?: string): Promise<RemoteCustomer[]> {
  const listed = await sageListAll<SageContact>(ctx, 'contacts', 'Sage contact list', {
    contact_type_id: 'CUSTOMER',
    ...(query?.trim() ? { search: query.trim() } : {}),
  });
  if (listed.overflowed) {
    throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation: 'Sage contact list', message: 'Sage contact list exceeded the page guard' });
  }
  return listed.items.map(toRemoteCustomer).filter((c): c is RemoteCustomer => !!c && !c.supplierOnly);
}

export async function getSageContact(ctx: SageCallContext, id: string): Promise<RemoteCustomer | null> {
  try {
    const body = await sageApiGet<SageContact>(ctx, `contacts/${encodeURIComponent(id)}${sageQuery({ attributes: 'all' })}`, 'Sage contact read');
    return toRemoteCustomer(body);
  } catch (err) {
    if (err instanceof AccountingProviderError && err.kind === 'not_found') return null;
    throw err;
  }
}

function contactBody(customer: AccountingCustomerPayload, reference: string | undefined): Record<string, unknown> {
  const name = customer.displayName.replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!name) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'Sage contact write', message: 'Sage contact name is empty' });
  }
  return {
    contact: {
      name,
      contact_type_ids: ['CUSTOMER'],
      ...(reference ? { reference } : {}),
      ...(customer.taxId ? { tax_number: customer.taxId.slice(0, 255) } : {}),
      ...(toAddress(customer.billAddr) ? { main_address: toAddress(customer.billAddr) } : {}),
      ...(toAddress(customer.shipAddr) ? { delivery_address: toAddress(customer.shipAddr) } : {}),
      ...(customer.billingEmail || customer.phone || customer.companyName ? {
        main_contact_person: {
          ...(customer.companyName ? { name: customer.companyName.slice(0, 200) } : {}),
          ...(customer.billingEmail ? { email: customer.billingEmail.slice(0, 100) } : {}),
          ...(customer.phone ? { telephone: customer.phone } : {}),
        },
      } : {}),
    },
  };
}

function toRef(contact: SageContact, operation: string): RemoteRef {
  if (!contact.id) {
    throw new AccountingProviderError({ kind: 'transient', provider: 'sage', operation, message: `${operation} returned no contact` });
  }
  return {
    id: contact.id,
    ...(contact.updated_at ? { remoteVersion: contact.updated_at } : {}),
    ...(fromAddress(contact.main_address) ? { billAddr: fromAddress(contact.main_address) } : {}),
    ...(fromAddress(contact.delivery_address) ? { shipAddr: fromAddress(contact.delivery_address) } : {}),
    ...(contact.currency?.id ? { currencyCode: contact.currency.id } : {}),
  };
}

async function findByReference(ctx: SageCallContext, reference: string): Promise<SageContact | null> {
  const listed = await sageListAll<SageContact>(ctx, 'contacts', 'Sage contact adoption', { search: reference });
  const hits = listed.items.filter((c) => c.reference === reference);
  if (hits.length > 1) {
    throw new AccountingProviderError({ kind: 'validation', provider: 'sage', operation: 'Sage contact adoption', message: 'Sage contact adoption is ambiguous' });
  }
  return hits[0] ?? null;
}

export async function upsertSageContact(
  ctx: SageCallContext, customer: AccountingCustomerPayload, mapping: AccountingEntityMapping | null,
): Promise<RemoteRef> {
  const reference = sageContactReference(customer.organizationId);
  if (mapping?.remoteEntityId) {
    const updated = await sageApiWrite<SageContact>(ctx, 'PUT', `contacts/${encodeURIComponent(mapping.remoteEntityId)}`, contactBody(customer, undefined), 'Sage contact update');
    return toRef(updated, 'Sage contact update');
  }
  const existing = await findByReference(ctx, reference);
  if (existing?.id) {
    const updated = await sageApiWrite<SageContact>(ctx, 'PUT', `contacts/${encodeURIComponent(existing.id)}`, contactBody(customer, undefined), 'Sage contact update');
    return toRef(updated, 'Sage contact update');
  }
  const created = await sageApiWrite<SageContact>(ctx, 'POST', 'contacts', contactBody(customer, reference), 'Sage contact create');
  return toRef(created, 'Sage contact create');
}
