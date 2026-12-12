import { S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';

import { addContentMd5ToDeleteObjects } from '../../apps/server/src/modules/S3/contentMd5';
import { runS3OrphanCleanup } from './cleanup';
import { createS3OrphanCleanupDeps } from './deps';
import { parseS3OrphanCleanupOptions } from './options';

const { Client } = pg;

const requireEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const run = async () => {
  const options = parseS3OrphanCleanupOptions(process.argv.slice(2));
  const bucket = requireEnv('S3_BUCKET');
  const filePath = (process.env.NEXT_PUBLIC_S3_FILE_PATH || 'files').replace(/\/+$/, '');

  const s3 = new S3Client({
    credentials: {
      accessKeyId: requireEnv('S3_ACCESS_KEY_ID'),
      secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY'),
    },
    endpoint: process.env.S3_INTERNAL_ENDPOINT || requireEnv('S3_ENDPOINT'),
    forcePathStyle: process.env.S3_ENABLE_PATH_STYLE === '1',
    region: process.env.S3_REGION || 'us-east-1',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  addContentMd5ToDeleteObjects(s3);

  const db = new Client({
    application_name: 'lobehub-s3-orphan-cleanup',
    connectionString: requireEnv('DATABASE_URL'),
    connectionTimeoutMillis: 8000,
    statement_timeout: 600_000,
  });
  await db.connect();

  try {
    const summary = await runS3OrphanCleanup(await createS3OrphanCleanupDeps({ bucket, db, s3 }), {
      apply: options.apply,
      filePath,
      minAgeHours: options.minAgeHours,
      now: new Date(),
    });

    console.log(
      JSON.stringify({ bucket, mode: options.apply ? 'apply' : 'dry-run', ...summary }, null, 2),
    );
    if (summary.failed.length > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

void run().catch((error) => {
  console.error('S3 orphan cleanup failed:', error);
  process.exitCode = 1;
});
