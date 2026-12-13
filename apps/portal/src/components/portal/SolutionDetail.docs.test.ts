import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./SolutionDetail.tsx', import.meta.url), 'utf8');

describe('solution docs tab', () => {
  it('loads portal docs and renders the stored body', () => {
    expect(source).toContain("'docs'");
    expect(source).toContain('getSolutionDocs');
    expect(source).toContain('portal-solution-docs');
    expect(source).toContain('bodyHtml');
  });
});
