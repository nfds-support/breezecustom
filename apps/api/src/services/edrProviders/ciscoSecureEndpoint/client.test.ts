import { describe, expect, it, vi } from 'vitest';
import type { GuardedFetch } from '../types';
import { CiscoSecureEndpointClient } from './client';

const CREDS = { clientId: 'client-id-01', clientSecret: 'client-secret-value', region: 'eu' as const };

function makeClient(fetchImpl: GuardedFetch) {
  return new CiscoSecureEndpointClient({
    creds: CREDS,
    fetch: fetchImpl,
    limiter: { acquire: async () => undefined },
    sleep: async () => undefined,
  });
}

describe('CiscoSecureEndpointClient', () => {
  it('uses the Europe visibility and API hosts', async () => {
    const fetchImpl: GuardedFetch = vi.fn(async (url) => {
      if (url.includes('visibility.eu.amp.cisco.com')) {
        return { status: 200, headers: new Headers(), text: async () => JSON.stringify({ access_token: 'vis-token-aaaa', expires_in: 600 }) };
      }
      if (url.includes('/v3/access_tokens')) {
        return { status: 200, headers: new Headers(), text: async () => JSON.stringify({ access_token: 'se-token-bbbbbbbb' }) };
      }
      return { status: 200, headers: new Headers(), text: async () => JSON.stringify({ data: [] }) };
    });
    const client = makeClient(fetchImpl);
    await client.listOrganizations();
    const urls = vi.mocked(fetchImpl).mock.calls.map((c) => c[0]);
    expect(urls[0]).toBe('https://visibility.eu.amp.cisco.com/iroh/oauth2/token');
    expect(urls[1]).toBe('https://api.eu.amp.cisco.com/v3/access_tokens');
    expect(urls[2]).toContain('https://api.eu.amp.cisco.com/v3/organizations');
  });

  it('never puts the client secret in a thrown error', async () => {
    const fetchImpl: GuardedFetch = vi.fn(async () => ({
      status: 500,
      headers: new Headers(),
      text: async () => `boom ${CREDS.clientSecret}`,
    }));
    const client = makeClient(fetchImpl);
    await expect(client.authenticate()).rejects.toMatchObject({ code: 'upstream_error' });
    await expect(client.authenticate()).rejects.not.toThrow(CREDS.clientSecret);
  });
});
