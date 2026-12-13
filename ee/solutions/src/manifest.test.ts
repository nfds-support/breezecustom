import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseExtensionManifestV1 } from '@breeze/extension-sdk';

const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

describe('solutions manifest', () => {
  it('parses and keeps Hudu article tables on the org cascade', () => {
    const parsed = parseExtensionManifestV1(manifest);
    expect(parsed.name).toBe('solutions');
    expect(parsed.routeNamespace).toBe('solutions');
    expect(parsed.jobs).toEqual([]);
    expect(parsed.tenancy.orgCascadeDeleteTables).toContain('solutions_solutions');
    expect(parsed.tenancy.orgCascadeDeleteTables).toContain('solutions_hudu_articles');
    expect(parsed.tenancy.orgCascadeDeleteTables).toContain('solutions_hudu_company_maps');
    expect(parsed.tenancy.orgCascadeDeleteTables).toContain('solutions_hudu_article_links');
    expect(parsed.tenancy.orgCascadeDeleteTables).not.toContain('solutions_hudu_connections');
    expect(parsed.tenancy.deviceCascadeDeleteTables).toEqual(['solutions_devices']);
    expect(parsed.tenancy.deviceOrgMoveDeleteTables).toEqual(['solutions_devices']);
    expect(parsed.tenancy.ticketOrgDenormalizedTables).toEqual(['solutions_ticket_watchers', 'solutions_tickets']);
    expect(parsed.tenancy.customOrgRewriteTables).toEqual(parsed.tenancy.ticketOrgDenormalizedTables);
  });

  it('classifies every cascaded column', () => {
    const parsed = parseExtensionManifestV1(manifest);
    for (const table of parsed.tenancy.orgCascadeDeleteTables) {
      const policy = parsed.tenancy.orgExportColumns?.[table];
      expect(policy, table).toBeTruthy();
      expect([...(policy?.include ?? []), ...(policy?.exclude ?? [])].length).toBeGreaterThan(0);
    }
  });
});
