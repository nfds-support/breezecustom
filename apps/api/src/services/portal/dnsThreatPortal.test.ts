import { describe, expect, it } from 'vitest';
import { DNS_THREAT_CATEGORIES } from '../../db/schema/dnsSecurity';

describe('portal DNS threat categories', () => {
  it('treats malware and phishing as threat categories the portal list includes', () => {
    expect(DNS_THREAT_CATEGORIES).toContain('malware');
    expect(DNS_THREAT_CATEGORIES).toContain('phishing');
    expect(DNS_THREAT_CATEGORIES).not.toContain('adult_content');
  });
});
