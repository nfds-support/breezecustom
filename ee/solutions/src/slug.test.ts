import { describe, expect, it } from 'vitest';
import { slugFromName } from './slug';

describe('slugFromName', () => {
  it('turns a solution name into a lowercase hyphen slug', () => {
    expect(slugFromName(' Client Portal ')).toBe('client-portal');
    expect(slugFromName('NFDS / Hosting')).toBe('nfds-hosting');
  });

  it('returns empty when the name has no slug characters', () => {
    expect(slugFromName('!!!')).toBe('');
  });
});
