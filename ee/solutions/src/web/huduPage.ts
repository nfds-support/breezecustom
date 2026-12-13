import {
  parseExtensionPageContextV1,
  type ExtensionHostApiV1,
  type ExtensionPageContextV1,
} from '@breeze/extension-web-sdk';

const STYLES = `
:host { display: block; font-family: system-ui, sans-serif; }
h1, h2 { margin: 0 0 0.75rem; }
.note { margin: 0.75rem 0; padding: 0.75rem; border: 1px solid #d0d5dd; border-radius: 6px; }
button, input, select { font: inherit; margin: 0.25rem 0.25rem 0.25rem 0; }
table { width: 100%; border-collapse: collapse; }
td, th { text-align: left; padding: 0.35rem 0.5rem; border-bottom: 1px solid #e4e7ec; }
`;

export class SolutionsHuduPage extends HTMLElement {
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
      this.#render('Hudu received an invalid host context.');
      return;
    }
    void this.#load();
  }

  async #load(): Promise<void> {
    if (!this.#hostApi || !this.#context) {
      this.#render('Hudu could not reach the API.');
      return;
    }
    const orgId = this.#context.organizationId;
    const connectionRes = await this.#hostApi.fetch('/api/v1/ext/solutions/hudu/connection');
    if (connectionRes.status === 403) {
      this.#render('Hudu connection settings need full partner access.');
      return;
    }
    if (!connectionRes.ok) {
      this.#render('Hudu settings could not be loaded.');
      return;
    }
    const connectionBody = await connectionRes.json() as {
      data: { connection: { baseUrl?: string; status?: string; lastError?: string | null; hasKey?: boolean } | null; dark: boolean; runs: Array<Record<string, unknown>> };
    };
    const companiesRes = await this.#hostApi.fetch('/api/v1/ext/solutions/hudu/companies');
    const companiesBody = companiesRes.ok
      ? await companiesRes.json() as { data: { companies: Array<{ huduCompanyId: string; name: string }>; maps: Array<{ orgId: string; huduCompanyId: string }> } }
      : { data: { companies: [], maps: [] } };
    const articlesRes = await this.#hostApi.fetch(`/api/v1/ext/solutions/hudu/articles?orgId=${encodeURIComponent(orgId)}`);
    const articlesBody = articlesRes.ok
      ? await articlesRes.json() as { data: { articles: Array<Record<string, unknown>>; links: Array<{ articleId: string; solutionId: string }> } }
      : { data: { articles: [], links: [] } };
    this.#renderPage(orgId, connectionBody.data, companiesBody.data, articlesBody.data);
  }

  #renderPage(
    orgId: string,
    connection: { connection: { baseUrl?: string; status?: string; lastError?: string | null; hasKey?: boolean } | null; dark: boolean; runs: Array<Record<string, unknown>> },
    catalog: { companies: Array<{ huduCompanyId: string; name: string }>; maps: Array<{ orgId: string; huduCompanyId: string }> },
    docs: { articles: Array<Record<string, unknown>>; links: Array<{ articleId: string; solutionId: string }> },
  ): void {
    this.#clear();
    this.#root.append(this.#el('h1', 'Hudu'));
    const note = this.#el('p', connection.dark
      ? 'Hudu sync stays dark until a base URL and API key are saved. New articles stay hidden until staff mark them portal-visible.'
      : 'One Hudu company maps to this organization. Articles copy into Breeze. New copies stay hidden until marked portal-visible.');
    note.className = 'note';
    this.#root.append(note);
    const url = this.#input('baseUrl', 'https://your-company.huducloud.com');
    url.value = connection.connection?.baseUrl ?? '';
    const key = this.#input('apiKey', 'API key');
    key.type = 'password';
    const save = this.#el('button', 'Save connection');
    save.addEventListener('click', () => { void this.#save(url.value, key.value); });
    const sync = this.#el('button', 'Sync now');
    sync.addEventListener('click', () => { void this.#sync(); });
    this.#root.append(url, key, save, sync);
    if (connection.connection?.status) this.#root.append(this.#el('p', `Status: ${connection.connection.status}`));
    if (connection.connection?.lastError) this.#root.append(this.#el('p', connection.connection.lastError));

    this.#root.append(this.#el('h2', 'Company map'));
    const mapped = catalog.maps.find((row) => row.orgId === orgId);
    const select = document.createElement('select');
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = catalog.companies.length ? 'Choose a Hudu company' : 'Sync to list companies';
    select.append(blank);
    for (const company of catalog.companies) {
      const option = document.createElement('option');
      option.value = company.huduCompanyId;
      option.textContent = company.name;
      if (mapped?.huduCompanyId === company.huduCompanyId) option.selected = true;
      select.append(option);
    }
    const mapButton = this.#el('button', 'Map company to this organization');
    mapButton.addEventListener('click', () => { void this.#map(orgId, select.value); });
    this.#root.append(select, mapButton);

    this.#root.append(this.#el('h2', 'Articles'));
    if (docs.articles.length === 0) {
      this.#root.append(this.#el('p', 'No articles copied yet. Map a company and sync.'));
      return;
    }
    const table = document.createElement('table');
    for (const article of docs.articles) {
      const tr = document.createElement('tr');
      const title = document.createElement('td');
      title.textContent = String(article.title ?? '');
      const visible = document.createElement('td');
      const toggle = this.#el('button', article.portalVisible ? 'Hide from portal' : 'Show in portal');
      toggle.addEventListener('click', () => {
        void this.#patch(orgId, String(article.id), { portalVisible: article.portalVisible !== true });
      });
      visible.append(toggle);
      const link = document.createElement('td');
      const solutionId = this.#input('solutionId', 'Solution id');
      const attach = this.#el('button', 'Link to solution');
      attach.addEventListener('click', () => { void this.#link(orgId, String(article.id), solutionId.value); });
      link.append(solutionId, attach);
      tr.append(title, visible, link);
      table.append(tr);
    }
    this.#root.append(table);
  }

  async #save(baseUrl: string, apiKey: string): Promise<void> {
    if (!this.#hostApi) return;
    const res = await this.#hostApi.fetch('/api/v1/ext/solutions/hudu/connection', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey: apiKey || undefined }),
    });
    if (!res.ok) {
      this.#render('The Hudu connection could not be saved.');
      return;
    }
    await this.#load();
  }

  async #sync(): Promise<void> {
    if (!this.#hostApi) return;
    const res = await this.#hostApi.fetch('/api/v1/ext/solutions/hudu/sync', { method: 'POST' });
    if (!res.ok) {
      this.#render('Sync could not be requested. Save a Hudu API key first.');
      return;
    }
    await this.#load();
  }

  async #map(orgId: string, huduCompanyId: string): Promise<void> {
    if (!this.#hostApi || !huduCompanyId) return;
    const res = await this.#hostApi.fetch(`/api/v1/ext/solutions/hudu/company-map?orgId=${encodeURIComponent(orgId)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ huduCompanyId }),
    });
    if (!res.ok) {
      this.#render('That company could not be mapped.');
      return;
    }
    await this.#load();
  }

  async #patch(orgId: string, articleId: string, body: { portalVisible: boolean }): Promise<void> {
    if (!this.#hostApi) return;
    const res = await this.#hostApi.fetch(`/api/v1/ext/solutions/hudu/articles/${articleId}?orgId=${encodeURIComponent(orgId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      this.#render('Article visibility could not be changed.');
      return;
    }
    await this.#load();
  }

  async #link(orgId: string, articleId: string, solutionId: string): Promise<void> {
    if (!this.#hostApi || !solutionId) return;
    const res = await this.#hostApi.fetch(`/api/v1/ext/solutions/hudu/articles/${articleId}/links?orgId=${encodeURIComponent(orgId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ solutionId }),
    });
    if (!res.ok) {
      this.#render('The article could not be linked to that solution.');
      return;
    }
    await this.#load();
  }

  #render(message: string): void {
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
