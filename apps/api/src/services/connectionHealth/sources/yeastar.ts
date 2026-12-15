import { yeastarIntegrations } from '../../../db/schema';
import { pax8Health } from '../../integrationStates';
import { partnerSyncSource } from './partnerSync';

const yeastar = partnerSyncSource({
  kind: 'yeastar',
  table: yeastarIntegrations,
  tableName: 'yeastar_integrations',
  intervalMinutes: 60,
  failedValue: 'failed',
  syncIntervalMinutes: 1440,
  withTimezone: true,
  displayName: 'Yeastar',
  fixHref: '/integrations#yeastar',
  verdict: pax8Health,
});

export const yeastarSource = yeastar.source;
export const yeastarObservation = yeastar.toObservation;
