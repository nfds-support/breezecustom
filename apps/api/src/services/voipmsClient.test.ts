import { describe, expect, it, vi } from 'vitest';
import { VoipmsClient, VOIPMS_API_URL } from './voipmsClient';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('VoipmsClient', () => {
  it('posts credentials and drops secrets from sub-account and DID reads', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(VOIPMS_API_URL);
      const body = String(init?.body ?? '');
      expect(body).toContain('method=getSubAccounts');
      expect(body).toContain('api_password=secret-pass');
      return jsonResponse({
        status: 'success',
        accounts: [{
          id: 9,
          account: '100000_desk',
          username: 'desk',
          description: 'Front desk',
          password: 'sip-secret',
        }],
      });
    });
    const client = new VoipmsClient({ apiUsername: 'ops@example.com', apiPassword: 'secret-pass' }, fetchImpl as never);
    const rows = await client.getSubAccounts();
    expect(rows).toEqual([{ account: '100000_desk', voipmsId: '9', username: 'desk', description: 'Front desk' }]);
    expect(JSON.stringify(rows)).not.toContain('sip-secret');
  });

  it('keeps bill options and drops port-out pins and SMS secrets', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      status: 'success',
      dids: [{
        did: '5551234567',
        description: 'Main',
        billing_type: '2',
        next_billing: '2026-12-01',
        cnam: '1',
        e911: '0',
        sms_available: '1',
        sms_enabled: '1',
        port_out_pin: 'pin-secret',
        smpp_pass: 'smpp-secret',
      }],
    }));
    const client = new VoipmsClient({ apiUsername: 'ops@example.com', apiPassword: 'secret-pass' }, fetchImpl as never);
    const rows = await client.getDids('100000_desk');
    expect(rows[0]).toMatchObject({ did: '5551234567', billingType: 'flat', cnam: true, e911Enabled: false, smsEnabled: true });
    expect(JSON.stringify(rows)).not.toContain('pin-secret');
    expect(JSON.stringify(rows)).not.toContain('smpp-secret');
  });

  it('refuses a write method before any request', async () => {
    const fetchImpl = vi.fn();
    const client = new VoipmsClient({ apiUsername: 'ops@example.com', apiPassword: 'secret-pass' }, fetchImpl as never);
    await expect((client as unknown as { call: (method: string, params: Record<string, string>) => Promise<unknown> }).call('addPayment', {})).rejects.toThrow(/not a read/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
