import type { S3Client } from '@aws-sdk/client-s3';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type pg from 'pg';

import type { S3OrphanCleanupDeps } from './cleanup';
import { legacyKeySuffixes } from './cleanup';

const LEGACY_URL_ROWS_SQL = `
  SELECT url FROM files WHERE url LIKE 'http%'
  UNION
  SELECT url FROM global_files WHERE url LIKE 'http%'`;

const REFERENCED_KEYS_SQL = `
  SELECT url AS key FROM files WHERE url = ANY($1::text[])
  UNION
  SELECT url AS key FROM global_files WHERE url = ANY($1::text[])
  UNION
  SELECT pathname AS key FROM file_uploads
  WHERE pathname = ANY($1::text[]) AND status IN ('active', 'cleaning')`;

/** Binds the cleanup to the bucket and to the database's file and upload tables. */
export const createS3OrphanCleanupDeps = async ({
  bucket,
  db,
  s3,
}: {
  bucket: string;
  db: pg.Client;
  s3: S3Client;
}): Promise<S3OrphanCleanupDeps> => {
  const legacyRows = await db.query<{ url: string }>(LEGACY_URL_ROWS_SQL);

  return {
    deleteObjects: async (keys) => {
      const { Errors } = await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      return (Errors ?? []).flatMap((error) => (error.Key ? [error.Key] : []));
    },
    findReferencedKeys: async (keys) => {
      const { rows } = await db.query<{ key: string }>(REFERENCED_KEYS_SQL, [keys]);
      return new Set(rows.map((row) => row.key));
    },
    legacyReferences: legacyKeySuffixes(legacyRows.rows.map((row) => row.url)),
    listObjects: async (prefix, continuationToken) => {
      const page = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          ContinuationToken: continuationToken,
          Prefix: prefix,
        }),
      );
      return {
        continuationToken: page.IsTruncated ? page.NextContinuationToken : undefined,
        objects: (page.Contents ?? []).flatMap((object) =>
          object.Key
            ? [{ key: object.Key, lastModified: object.LastModified, size: object.Size ?? 0 }]
            : [],
        ),
      };
    },
    report: (orphan) =>
      console.log(`${orphan.key}\t${orphan.size}\t${orphan.lastModified?.toISOString()}`),
  };
};
