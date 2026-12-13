import { describe, expect, it, vi } from 'vitest';
import { ciscoSecureEndpointAdapter } from './adapter';
import type { EdrAdapterContext } from '../types';

function ctx(): EdrAdapterContext {
  return {
    creds: { clientId: 'client-id-1', clientSecret: 'client-secret', region: 'us' },
    baseUrl: null,
    region: 'us',
    fetch: vi.fn(async () => {
      throw new Error('Cisco must not be called');
    }),
    limiter: { acquire: vi.fn(async () => undefined) },
    runCache: new Map(),
  };
}

describe('cisco secure endpoint dark adapter', () => {
  it('refuses the connection test without calling Cisco', async () => {
    const adapterCtx = ctx();
    await expect(ciscoSecureEndpointAdapter.testConnection(adapterCtx)).resolves.toEqual({
      ok: false,
      reauth: false,
      error: 'Cisco Secure Endpoint sync is not enabled in this release',
    });
    expect(adapterCtx.fetch).not.toHaveBeenCalled();
  });

  it('refuses inventory and detections without calling Cisco', async () => {
    const adapterCtx = ctx();
    const tenant = { vendorTenantId: 'org-1', apiHost: null };
    await expect(ciscoSecureEndpointAdapter.listTenants(adapterCtx, { id: 'root', type: 'partner' })).rejects.toMatchObject({ code: 'adapter_dark' });
    await expect(ciscoSecureEndpointAdapter.listEndpoints(adapterCtx, tenant)).rejects.toMatchObject({ code: 'adapter_dark' });
    await expect(ciscoSecureEndpointAdapter.listDetections(adapterCtx, tenant, null, new Date())).rejects.toMatchObject({ code: 'adapter_dark' });
    expect(adapterCtx.fetch).not.toHaveBeenCalled();
    expect(ciscoSecureEndpointAdapter.capabilities.actions).toEqual([]);
  });
});
