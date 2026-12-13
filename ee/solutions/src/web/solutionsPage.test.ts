import { describe, expect, it, vi } from 'vitest';
import { SolutionsPage } from './solutionsPage';
import { defineSolutionsElements } from './index';
import type { ExtensionHostApiV1 } from '@breeze/extension-web-sdk';

const ORG_ID = '22222222-2222-4222-8222-222222222222';

function host(fetchImpl: ExtensionHostApiV1['fetch']): ExtensionHostApiV1 {
  return {
    contractVersion: 1,
    extensionName: 'solutions',
    apiBase: '/api/v1/ext/solutions/',
    fetch: fetchImpl,
  };
}

async function mount(fetchImpl: ExtensionHostApiV1['fetch']): Promise<SolutionsPage> {
  defineSolutionsElements();
  const page = document.createElement('solutions-page') as SolutionsPage;
  document.body.append(page);
  page.hostApi = host(fetchImpl);
  page.context = {
    contractVersion: 1,
    extensionName: 'solutions',
    path: '/solutions',
    organizationId: ORG_ID,
  };
  await vi.waitFor(() => {
    expect(page.shadowRoot?.textContent).toContain('Create solution');
  });
  return page;
}

describe('solutions staff page', () => {
  it('registers the custom element once', () => {
    defineSolutionsElements();
    expect(customElements.get('solutions-page')).toBe(SolutionsPage);
    expect(customElements.get('solutions-hudu-page')).toBeTruthy();
  });

  it('explains that a destroyed Beanstalk host does not remove the solution', () => {
    const source = SolutionsPage.toString();
    expect(source).toContain('Elastic Beanstalk');
    expect(source).toContain('The solution remains');
  });

  it('creates from the name when slug is blank and keeps the form after a failed save', async () => {
    const posts: Array<{ name: string; slug: string; hostingNote: string }> = [];
    const page = await mount(async (path, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        posts.push(JSON.parse(String(init?.body)) as { name: string; slug: string; hostingNote: string });
        return new Response(JSON.stringify({ error: 'Name is required' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(path).toContain(`/api/v1/ext/solutions/solutions?orgId=${ORG_ID}`);
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const name = page.shadowRoot!.querySelector('input[name="name"]') as HTMLInputElement;
    const slug = page.shadowRoot!.querySelector('input[name="slug"]') as HTMLInputElement;
    name.value = 'Client Portal';
    slug.value = '';
    const create = [...page.shadowRoot!.querySelectorAll('button')].find((button) => button.textContent === 'Create solution');
    create!.click();

    await vi.waitFor(() => {
      expect(page.shadowRoot?.querySelector('[data-save-error]')?.textContent).toBe('Name is required');
    });
    expect(posts).toEqual([{ name: 'Client Portal', slug: 'client-portal', hostingNote: '' }]);
    expect(page.shadowRoot?.querySelector('input[name="name"]')).toBeTruthy();
    expect(page.shadowRoot?.textContent).toContain('Create solution');
    page.remove();
  });
});
