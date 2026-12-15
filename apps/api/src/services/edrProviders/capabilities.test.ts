import { describe, expect, it } from 'vitest';
import { capabilitySnapshot } from './capabilities';
import { bitdefenderAdapter } from './bitdefender/adapter';
import { ciscoSecureEndpointAdapter } from './ciscoSecureEndpoint/adapter';
import { emsisoftAdapter } from './emsisoft/adapter';

describe('capabilitySnapshot', () => {
  it('is the adapter capability keys plus the key-specific degradation notes from the last test', () => {
    expect(capabilitySnapshot(bitdefenderAdapter, ['quarantine: API not enabled on key'])).toEqual([
      'tenants:partner',
      'detections:poll_and_push',
      'installer:api_generated_link',
      'action:isolate',
      'action:unisolate',
      'action:scan',
      'note:quarantine: API not enabled on key',
    ]);
  });

  it('no notes -> keys only', () => {
    expect(capabilitySnapshot(bitdefenderAdapter, [])).toEqual([
      'tenants:partner', 'detections:poll_and_push', 'installer:api_generated_link',
      'action:isolate', 'action:unisolate', 'action:scan',
    ]);
  });

  it('emsisoft: partner tenants, polled detections, no installer, no actions in PR-A', () => {
    expect(capabilitySnapshot(emsisoftAdapter, [])).toEqual(['tenants:partner', 'detections:poll', 'installer:none']);
  });

  it('cisco secure endpoint: partner tenants, polled detections, no installer, no actions', () => {
    expect(capabilitySnapshot(ciscoSecureEndpointAdapter, ['auth: XDR or Secure Client API client'])).toEqual([
      'tenants:partner', 'detections:poll', 'installer:none',
      'note:auth: XDR or Secure Client API client',
    ]);
  });
});
