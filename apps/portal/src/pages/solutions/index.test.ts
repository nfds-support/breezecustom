import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const listPage = readFileSync(new URL('./index.astro', import.meta.url), 'utf8');
const detailPage = readFileSync(new URL('./[id].astro', import.meta.url), 'utf8');

describe('solutions portal pages', () => {
  it('bounces a switched-off Solutions page', () => {
    expect(listPage).toContain('redirectToPortalHomeAfterDisabled(Astro)');
    expect(detailPage).toContain('redirectToPortalHomeAfterDisabled(Astro)');
    expect(listPage).toContain('portalApi.getSolutions');
    expect(detailPage).toContain('portalApi.getSolution');
    expect(detailPage).toContain('documentation');
  });
});
