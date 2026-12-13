import { voipmsIntegrations } from '../../../db/schema';
import { pax8Health } from '../../integrationStates';
import { partnerSyncSource } from './partnerSync';

const voipms = partnerSyncSource({
  kind: 'voipms',
  table: voipmsIntegrations,
  tableName: 'voipms_integrations',
  intervalMinutes: 60,
  failedValue: 'failed',
  syncIntervalMinutes: 1440,
  withTimezone: true,
  displayName: 'VoIP.ms',
  fixHref: '/integrations#voipms',
  verdict: pax8Health,
});

export const voipmsSource = voipms.source;
export const voipmsObservation = voipms.toObservation;
