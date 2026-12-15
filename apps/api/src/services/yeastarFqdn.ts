/** Normalize a hosted PBX host. Rejects schemes with a path, ports, IPs, and localhost. */
export function normalizePbxFqdn(input: string): string | null {
  let host = input.trim().toLowerCase().replace(/\.$/, '');
  if (host.startsWith('https://')) host = host.slice('https://'.length);
  if (host.startsWith('http://')) return null;
  if (!host || host.includes('/') || host.includes(':') || host.includes('@') || host.includes('?')) return null;
  if (host === 'localhost' || host.endsWith('.localhost')) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
  return host;
}

/** Exact name match only. The caller must not write a map from this result. */
export function suggestOrgId(
  row: { customerLabel: string | null; name: string | null },
  orgs: readonly { id: string; name: string }[],
): string | null {
  const needles = [row.customerLabel, row.name]
    .map((value) => value?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value));
  if (needles.length === 0) return null;
  const hits = orgs.filter((org) => needles.includes(org.name.trim().toLowerCase()));
  return hits.length === 1 ? hits[0]!.id : null;
}

export function isCloudPbxProductName(name: string | null): boolean {
  if (!name) return false;
  const value = name.toLowerCase();
  return value.includes('cloud pbx') || value.includes('pce instance');
}
