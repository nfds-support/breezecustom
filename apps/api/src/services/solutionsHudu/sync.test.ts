import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { articleFingerprint, archiveMissingSeenClause } from './sync';

describe('articleFingerprint', () => {
  it('changes when the body changes and stays stable otherwise', () => {
    const first = articleFingerprint('Title', '<p>One</p>', '2026-01-01T00:00:00Z');
    expect(articleFingerprint('Title', '<p>One</p>', '2026-01-01T00:00:00Z')).toBe(first);
    expect(articleFingerprint('Title', '<p>Two</p>', '2026-01-01T00:00:00Z')).not.toBe(first);
  });
});

function containsArrayParam(node: unknown, target: string[]): boolean {
  if (Array.isArray(node)) {
    if (node.length === target.length && node.every((v, i) => v === target[i])) return true;
    return node.some((child) => containsArrayParam(child, target));
  }
  if (node && typeof node === 'object' && Array.isArray((node as { queryChunks?: unknown[] }).queryChunks)) {
    return (node as { queryChunks: unknown[] }).queryChunks.some((child) => containsArrayParam(child, target));
  }
  return false;
}

function flattenSqlText(node: unknown): string {
  if (node && typeof node === 'object') {
    const asValue = node as { value?: unknown };
    if (Array.isArray(asValue.value)) return (asValue.value as unknown[]).join('');
    const asChunks = node as { queryChunks?: unknown[] };
    if (Array.isArray(asChunks.queryChunks)) return asChunks.queryChunks.map(flattenSqlText).join('');
  }
  return '';
}

describe('archiveMissingSeenClause', () => {
  it('binds an empty seen list as ARRAY[]::text[] so Postgres does not see ANY(())', () => {
    const clause = archiveMissingSeenClause([]);
    const text = flattenSqlText(clause);
    expect(text).toContain('ARRAY[]::text[]');
    expect(text).not.toContain('ANY(())');
    expect(containsArrayParam(clause, [])).toBe(false);
  });

  it('binds seen article ids inside an explicit text array, not as a raw array param', () => {
    const ids = ['101', '202'];
    const clause = archiveMissingSeenClause(ids);
    expect(containsArrayParam(clause, ids)).toBe(false);
    const text = flattenSqlText(clause);
    expect(text).toContain('ARRAY[');
    expect(text).toContain('::text[]');
  });

  it('shows the raw-array form is the shape that rendered ANY(())', () => {
    const seenIds: string[] = [];
    const broken = sql`ANY(${seenIds})`;
    expect(containsArrayParam(broken, seenIds)).toBe(true);
  });
});
