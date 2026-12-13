import { describe, expect, it } from 'vitest';
import { normalizeHuduBaseUrl } from './client';

describe('normalizeHuduBaseUrl', () => {
  it('keeps an https origin and drops a trailing slash', () => {
    expect(normalizeHuduBaseUrl('https://example.huducloud.com/')).toBe('https://example.huducloud.com');
  });

  it('rejects http and embedded credentials', () => {
    expect(() => normalizeHuduBaseUrl('http://example.huducloud.com')).toThrow(/https/);
    expect(() => normalizeHuduBaseUrl('https://user:pass@example.huducloud.com')).toThrow(/credentials/);
  });
});
