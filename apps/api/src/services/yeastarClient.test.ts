import { describe, expect, it, vi } from 'vitest';
import { YeastarPartnerClient, YeastarPbxClient, YEASTAR_PARTNER_API_ORIGIN } from './yeastarClient';
import { normalizePbxFqdn, suggestOrgId } from './yeastarFqdn';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('YeastarPartnerClient', () => {
  it('lists cloud PBX hosts and drops activation codes', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/openapi/v1/oauth/token')) {
        expect(String(init?.body ?? '')).toContain('grant_type=pp_credentials');
        expect(String(init?.body ?? '')).toContain('client_secret=partner-secret');
        return jsonResponse({ code: 'success', result: { token: 'tok' } });
      }
      if (url.includes('/product_list')) {
        return jsonResponse({
          code: 'success',
          result: [
            { name: 'Cloud PBX (PCE Instance)', productId: 13 },
            { name: 'Software PBX (PSE Self-hosted)', productId: 12 },
          ],
        });
      }
      expect(url.startsWith(`${YEASTAR_PARTNER_API_ORIGIN}/product/openapi/instance_product/v1/client/instance_product_list`)).toBe(true);
      expect(url).toContain('productId=13');
      return jsonResponse({
        code: 'success',
        result: {
          totalPage: 1,
          results: [{
            url: 'docs.test.yeastarcloud.com',
            productNo: '3658B4311196UZ4A',
            planName: 'Ultimate Plan',
            planStatus: 'subscribing',
            activationCode: 'EQQI-CFKS-KSKW-EFFP-KQE6',
            endUserInfo: { companyName: 'Acme Phones', address: 'Customer Address.' },
          }],
        },
      });
    });
    const client = new YeastarPartnerClient({ clientId: 'partner-id', clientSecret: 'partner-secret' }, fetchImpl as never);
    const rows = await client.listCloudPbxs();
    expect(rows).toEqual([{
      fqdn: 'docs.test.yeastarcloud.com',
      productNo: '3658B4311196UZ4A',
      name: 'Ultimate Plan',
      customerLabel: 'Acme Phones',
      planName: 'Ultimate Plan',
      planStatus: 'subscribing',
    }]);
    expect(JSON.stringify(rows)).not.toContain('EQQI-CFKS');
    expect(JSON.stringify(rows)).not.toContain('Customer Address');
  });

  it('refuses a Partner Portal write path before any request', async () => {
    const fetchImpl = vi.fn();
    const client = new YeastarPartnerClient({ clientId: 'partner-id', clientSecret: 'partner-secret' }, fetchImpl as never);
    await expect((client as unknown as { request: (url: string, init: RequestInit, kind: 'partner') => Promise<unknown> })
      .request(`${YEASTAR_PARTNER_API_ORIGIN}/product/openapi/instance_product/v1/order`, { method: 'POST' }, 'partner'))
      .rejects.toThrow(/not a read/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('YeastarPbxClient', () => {
  it('reads inventory counts and drops extension emails and trunk usernames', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url.startsWith('https://pbx.example.com/')).toBe(true);
      if (url.includes('/get_token')) {
        expect(String(init?.body ?? '')).toContain('"password":"pbx-secret"');
        return jsonResponse({ errcode: 0, access_token: 'pbx-token' });
      }
      if (url.includes('/system/information')) {
        return jsonResponse({ errcode: 0, data: { device_name: 'Front', sn: 'SN1', firmware_version: '84.20' } });
      }
      if (url.includes('/extension/list')) {
        return jsonResponse({ errcode: 0, total_number: 12, data: [{ email_addr: 'leo@example.com', mobile_number: '15880123456' }] });
      }
      if (url.includes('/trunk/list')) {
        return jsonResponse({ errcode: 0, total_number: 3, data: [{ username: '6701' }] });
      }
      return jsonResponse({ errcode: 0, total_number: 7, data: [] });
    });
    const client = new YeastarPbxClient({ fqdn: 'pbx.example.com', clientId: 'pbx-id', clientSecret: 'pbx-secret' }, fetchImpl as never);
    const inventory = await client.inventory();
    expect(inventory).toEqual({
      deviceName: 'Front',
      serial: 'SN1',
      firmwareVersion: '84.20',
      extensionCount: 12,
      trunkCount: 3,
      inboundRouteCount: 7,
    });
    expect(JSON.stringify(inventory)).not.toContain('leo@example.com');
    expect(JSON.stringify(inventory)).not.toContain('6701');
  });

  it('refuses a password endpoint before any request', async () => {
    const fetchImpl = vi.fn();
    const client = new YeastarPbxClient({ fqdn: 'pbx.example.com', clientId: 'pbx-id', clientSecret: 'pbx-secret' }, fetchImpl as never);
    await expect((client as unknown as { request: (url: string, init: RequestInit, kind: 'pbx') => Promise<unknown> })
      .request('https://pbx.example.com/openapi/v1.0/extension/getpassword', { method: 'GET' }, 'pbx'))
      .rejects.toThrow(/not a read/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('yeastar host and suggestion', () => {
  it('accepts a hosted FQDN and rejects an address or a path', () => {
    expect(normalizePbxFqdn('https://Docs.Test.Yeastarcloud.com')).toBe('docs.test.yeastarcloud.com');
    expect(normalizePbxFqdn('127.0.0.1')).toBeNull();
    expect(normalizePbxFqdn('pbx.example.com/openapi')).toBeNull();
  });

  it('suggests one exact organization name and does not invent a map', () => {
    expect(suggestOrgId(
      { customerLabel: 'Acme Phones', name: 'Ultimate Plan' },
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Acme Phones' }],
    )).toBe('11111111-1111-4111-8111-111111111111');
    expect(suggestOrgId(
      { customerLabel: 'Acme', name: null },
      [
        { id: '11111111-1111-4111-8111-111111111111', name: 'Acme' },
        { id: '22222222-2222-4222-8222-222222222222', name: 'Acme' },
      ],
    )).toBeNull();
  });
});
