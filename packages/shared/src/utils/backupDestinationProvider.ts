/**
 * Backup destinations that speak the S3 API.
 *
 * `s3` is Amazon S3 or any S3-compatible endpoint the operator names.
 * `backblaze` is Backblaze B2 through that same S3-compatible API: the
 * destination keeps the Backblaze label, and reads and writes use the S3
 * client, endpoint, region and key pair. Azure Blob and Google Cloud are not
 * in this set; create still refuses them.
 */
export const S3_COMPATIBLE_BACKUP_PROVIDERS = ['s3', 'backblaze'] as const;

export type S3CompatibleBackupProvider = (typeof S3_COMPATIBLE_BACKUP_PROVIDERS)[number];

export function isS3CompatibleBackupProvider(provider: unknown): provider is S3CompatibleBackupProvider {
  return provider === 's3' || provider === 'backblaze';
}
