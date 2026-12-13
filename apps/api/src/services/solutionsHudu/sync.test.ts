import { describe, expect, it } from 'vitest';
import { articleFingerprint } from './sync';

describe('articleFingerprint', () => {
  it('changes when the body changes and stays stable otherwise', () => {
    const first = articleFingerprint('Title', '<p>One</p>', '2026-01-01T00:00:00Z');
    expect(articleFingerprint('Title', '<p>One</p>', '2026-01-01T00:00:00Z')).toBe(first);
    expect(articleFingerprint('Title', '<p>Two</p>', '2026-01-01T00:00:00Z')).not.toBe(first);
  });
});
