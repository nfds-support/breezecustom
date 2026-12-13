import {
  parseExtensionPageContextV1,
  type ExtensionHostApiV1,
  type ExtensionPageContextV1,
} from '@breeze/extension-web-sdk';
import { slugFromName } from '../slug';

const STYLES = `
:host { display: block; font-family: system-ui, sans-serif; }
h1, h2 { margin: 0 0 0.75rem; }
.note { margin: 0.75rem 0; padding: 0.75rem; border: 1px solid #d0d5dd; border-radius: 6px; }
button, input, select, textarea { font: inherit; margin: 0.25rem 0.25rem 0.25rem 0; }
table { width: 100%; border-collapse: collapse; }
td, th { text-align: left; padding: 0.35rem 0.5rem; border-bottom: 1px solid #e4e7ec; }
`;

export class SolutionsPage extends HTMLElement {
  #hostApi: ExtensionHostApiV1 | null = null;
  #context: ExtensionPageContextV1 | null = null;
  #root: ShadowRoot;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    this.#root.append(style);
  }

  set hostApi(value: ExtensionHostApiV1) {
    this.#hostApi = value;
  }

  set context(value: unknown) {
    try {
      this.#context = parseExtensionPageContextV1(value);
    } catch {
      this.#renderMessage('Solutions received an invalid host context.');
      return;
    }
    void this.#load();
  }

  async #load(): Promise<void> {
    if (!this.#context || !this.#hostApi) {
      this.#renderMessage('Solutions could not reach the API.');
      return;
    }
    const orgId = this.#context.organizationId;
    const selected = window.location.hash.replace(/^#/, '');
    const listRes = await this.#hostApi.fetch(`/api/v1/ext/solutions/solutions?orgId=${encodeURIComponent(orgId)}`);
    if (!listRes.ok) {
      this.#renderMessage('Solutions could not be loaded.');
      return;
    }
    const list = await listRes.json() as { data: Array<{ id: string; name: string; status: string; hostingNote?: string | null }> };
    if (selected && list.data.some((row) => row.id === selected)) {
      await this.#renderDetail(orgId, selected);
      return;
    }
    this.#renderList(list.data);
  }

  #renderList(rows: Array<{ id: string; name: string; status: string; hostingNote?: string | null }>): void {
    this.#clear();
    this.#root.append(this.#el('h1', 'Solutions'));
    this.#root.append(this.#el('p', 'Customer solutions for this organization. A host link follows the live agent device. When that device is destroyed, the link goes with it and the solution stays. Relink a replacement host here.'));
    const name = this.#input('name', 'Name');
    const slug = this.#input('slug', 'Slug');
    const hosting = this.#input('hosting', 'Hosting note');
    const create = this.#el('button', 'Create solution');
    create.addEventListener('click', () => { void this.#create(name, slug, hosting); });
    this.#root.append(name, slug, hosting, create);
    if (rows.length === 0) {
      this.#root.append(this.#el('p', 'No solutions yet. Create one to start linking hosts, tickets, and contracts.'));
      return;
    }
    const table = document.createElement('table');
    for (const row of rows) {
      const tr = document.createElement('tr');
      const link = document.createElement('a');
      link.href = `#${row.id}`;
      link.textContent = row.name;
      link.addEventListener('click', (event) => {
        event.preventDefault();
        window.location.hash = row.id;
        void this.#load();
      });
      const nameCell = document.createElement('td');
      nameCell.append(link);
      const status = document.createElement('td');
      status.textContent = row.status;
      const host = document.createElement('td');
      host.textContent = row.hostingNote ?? '';
      tr.append(nameCell, status, host);
      table.append(tr);
    }
    this.#root.append(table);
  }

  async #renderDetail(orgId: string, id: string): Promise<void> {
    const res = await this.#hostApi!.fetch(`/api/v1/ext/solutions/solutions/${id}?orgId=${encodeURIComponent(orgId)}`);
    if (!res.ok) {
      this.#renderMessage('That solution could not be loaded.');
      return;
    }
    const body = await res.json() as { data: Record<string, unknown> };
    const detail = body.data;
    const solution = detail.solution as { name: string; summary?: string | null; hostingNote?: string | null; status: string };
    this.#clear();
    const back = this.#el('button', 'Back to solutions');
    back.addEventListener('click', () => { window.location.hash = ''; void this.#load(); });
    this.#root.append(back, this.#el('h1', solution.name));
    const note = this.#el('p', 'Infrastructure on this page is the set of live agent devices linked to the solution. Elastic Beanstalk and similar hosts are created and destroyed often. Destroying a host deletes that device and its link. The solution remains. Link the replacement device when it starts reporting.');
    note.className = 'note';
    this.#root.append(note);
    if (solution.summary) this.#root.append(this.#el('p', solution.summary));
    if (solution.hostingNote) this.#root.append(this.#el('p', `Hosting: ${solution.hostingNote}`));
    const retire = document.createElement('button');
    retire.textContent = solution.status === 'retired' ? 'Retired' : 'Retire solution';
    retire.disabled = solution.status === 'retired';
    retire.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}?orgId=${encodeURIComponent(orgId)}`, 'PATCH', { status: 'retired' }); });
    this.#root.append(retire);
    this.#section('Linked devices', detail.devices as Array<Record<string, unknown>>, ['hostname', 'status']);
    const deviceId = this.#input('deviceId', 'Device id');
    const linkDevice = this.#el('button', 'Link device');
    linkDevice.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/devices?orgId=${encodeURIComponent(orgId)}`, 'POST', { deviceId: deviceId.value }); });
    this.#root.append(deviceId, linkDevice);
    this.#section('Linked tickets', detail.tickets as Array<Record<string, unknown>>, ['subject', 'status']);
    const ticketId = this.#input('ticketId', 'Ticket id');
    const linkTicket = this.#el('button', 'Link ticket');
    linkTicket.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/tickets?orgId=${encodeURIComponent(orgId)}`, 'POST', { ticketId: ticketId.value }); });
    this.#root.append(ticketId, linkTicket);
    this.#section('Managers', detail.managers as Array<Record<string, unknown>>, ['name', 'email']);
    const contactId = this.#input('contactId', 'Manager contact id');
    const addManager = this.#el('button', 'Add manager');
    addManager.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/managers?orgId=${encodeURIComponent(orgId)}`, 'POST', { contactId: contactId.value }); });
    this.#root.append(contactId, addManager);
    this.#section('Watchers', detail.watchers as Array<Record<string, unknown>>, ['ticketId', 'email', 'contactId']);
    const watcherTicket = this.#input('watcherTicket', 'Watcher ticket id');
    const watcherEmail = this.#input('watcherEmail', 'Watcher email');
    const addWatcher = this.#el('button', 'Add watcher');
    addWatcher.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/watchers?orgId=${encodeURIComponent(orgId)}`, 'POST', { ticketId: watcherTicket.value, email: watcherEmail.value }); });
    this.#root.append(watcherTicket, watcherEmail, addWatcher);
    this.#section('Contracts', detail.contracts as Array<Record<string, unknown>>, ['name', 'status']);
    const contractId = this.#input('contractId', 'Contract id');
    const linkContract = this.#el('button', 'Link contract');
    linkContract.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/contracts?orgId=${encodeURIComponent(orgId)}`, 'POST', { contractId: contractId.value }); });
    this.#root.append(contractId, linkContract);
    const unlinkDevice = this.#el('button', 'Unlink device');
    unlinkDevice.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/devices/${encodeURIComponent(deviceId.value)}?orgId=${encodeURIComponent(orgId)}`, 'DELETE', {}); });
    this.#root.append(unlinkDevice);
    this.#section('Invoices', detail.invoices as Array<Record<string, unknown>>, ['invoiceNumber', 'status']);
    const invoiceId = this.#input('invoiceId', 'Invoice id');
    const linkInvoice = this.#el('button', 'Link invoice');
    linkInvoice.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/invoices?orgId=${encodeURIComponent(orgId)}`, 'POST', { invoiceId: invoiceId.value }); });
    this.#root.append(invoiceId, linkInvoice);
    this.#section('Releases', detail.releases as Array<Record<string, unknown>>, ['id', 'version', 'title', 'status']);
    const version = this.#input('version', 'Version');
    const title = this.#input('title', 'Release title');
    const addRelease = this.#el('button', 'Draft release');
    addRelease.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/releases?orgId=${encodeURIComponent(orgId)}`, 'POST', { version: version.value, title: title.value, releaseNotes: '' }); });
    const releaseId = this.#input('releaseId', 'Release id to publish');
    const publishRelease = this.#el('button', 'Publish release');
    publishRelease.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/releases/${encodeURIComponent(releaseId.value)}/publish?orgId=${encodeURIComponent(orgId)}`, 'POST', {}); });
    this.#root.append(version, title, addRelease, releaseId, publishRelease);
    this.#section('Notices', detail.notices as Array<Record<string, unknown>>, ['id', 'kind', 'title', 'status']);
    const noticeTitle = this.#input('noticeTitle', 'Notice title');
    const addNotice = this.#el('button', 'Draft notice');
    addNotice.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/notices?orgId=${encodeURIComponent(orgId)}`, 'POST', { kind: 'maintenance', title: noticeTitle.value, body: '' }); });
    const noticeId = this.#input('noticeId', 'Notice id to publish');
    const publishNotice = this.#el('button', 'Publish notice');
    publishNotice.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/notices/${encodeURIComponent(noticeId.value)}/publish?orgId=${encodeURIComponent(orgId)}`, 'POST', {}); });
    this.#root.append(noticeTitle, addNotice, noticeId, publishNotice);
    this.#section('Maintenance plans', detail.plans as Array<Record<string, unknown>>, ['name', 'cadence', 'status']);
    const planName = this.#input('planName', 'Plan name');
    const addPlan = this.#el('button', 'Add maintenance plan');
    addPlan.addEventListener('click', () => { void this.#mutate(`/api/v1/ext/solutions/solutions/${id}/plans?orgId=${encodeURIComponent(orgId)}`, 'POST', { name: planName.value, cadence: 'monthly' }); });
    this.#root.append(planName, addPlan);
  }

  async #create(name: HTMLInputElement, slug: HTMLInputElement, hosting: HTMLInputElement): Promise<void> {
    if (!this.#context) return;
    const trimmedName = name.value.trim();
    const slugValue = slug.value.trim() || slugFromName(trimmedName);
    await this.#mutate(`/api/v1/ext/solutions/solutions?orgId=${encodeURIComponent(this.#context.organizationId)}`, 'POST', {
      name: trimmedName,
      slug: slugValue,
      hostingNote: hosting.value,
    });
  }

  async #mutate(path: string, method: string, payload: unknown): Promise<void> {
    if (!this.#hostApi) return;
    const res = await this.#hostApi.fetch(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const failure = await res.json().catch(() => null) as { error?: string } | null;
      this.#showSaveError(failure?.error?.trim() || 'That change could not be saved.');
      return;
    }
    await this.#load();
  }

  #showSaveError(message: string): void {
    const existing = this.#root.querySelector('[data-save-error]');
    if (existing) {
      existing.textContent = message;
      return;
    }
    const note = this.#el('p', message);
    note.setAttribute('data-save-error', 'true');
    note.className = 'note';
    this.#root.append(note);
  }

  #section(title: string, rows: Array<Record<string, unknown>> | undefined, keys: string[]): void {
    this.#root.append(this.#el('h2', title));
    if (!rows || rows.length === 0) {
      this.#root.append(this.#el('p', 'None linked.'));
      return;
    }
    const table = document.createElement('table');
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const key of keys) {
        const td = document.createElement('td');
        td.textContent = row[key] == null ? '' : String(row[key]);
        tr.append(td);
      }
      table.append(tr);
    }
    this.#root.append(table);
  }

  #renderMessage(message: string): void {
    this.#clear();
    this.#root.append(this.#el('p', message));
  }

  #clear(): void {
    for (const child of [...this.#root.children]) {
      if (child.tagName !== 'STYLE') child.remove();
    }
  }

  #el(tag: string, text: string): HTMLElement {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  #input(name: string, placeholder: string): HTMLInputElement {
    const input = document.createElement('input');
    input.name = name;
    input.placeholder = placeholder;
    return input;
  }
}
