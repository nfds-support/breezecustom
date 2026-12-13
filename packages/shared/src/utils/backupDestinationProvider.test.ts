import { describe, expect, it } from 'vitest';
import { isS3CompatibleBackupProvider } from './backupDestinationProvider';

describe('isS3CompatibleBackupProvider', () => {
  it('accepts S3 and Backblaze, the destinations that use the S3 client', () => {
    expect(isS3CompatibleBackupProvider('s3')).toBe(true);
    expect(isS3CompatibleBackupProvider('backblaze')).toBe(true);
  });

  it('rejects local disk and the label-only cloud providers', () => {
    expect(isS3CompatibleBackupProvider('local')).toBe(false);
    expect(isS3CompatibleBackupProvider('azure_blob')).toBe(false);
    expect(isS3CompatibleBackupProvider('google_cloud')).toBe(false);
    expect(isS3CompatibleBackupProvider(null)).toBe(false);
  });
});
