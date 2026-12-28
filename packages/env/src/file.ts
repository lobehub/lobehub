import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

const DEFAULT_S3_FILE_PATH = 'files';

export const getFileConfig = () => {
  if (!!process.env.NEXT_PUBLIC_S3_DOMAIN) {
    console.warn(
      '⚠️ `NEXT_PUBLIC_S3_DOMAIN` will be de deprecated in the next major version, please replace it with `S3_PUBLIC_DOMAIN` in your env',
    );
  }

  const S3_PUBLIC_DOMAIN = process.env.S3_PUBLIC_DOMAIN || process.env.NEXT_PUBLIC_S3_DOMAIN;

  return createEnv({
    // Container images declare every variable with an empty default.
    emptyStringAsUndefined: true,
    clientPrefix: 'NEXT_PUBLIC_',
    client: {
      /**
       * @deprecated
       */
      NEXT_PUBLIC_S3_DOMAIN: z.string().optional(),
      NEXT_PUBLIC_S3_FILE_PATH: z.string().optional(),
    },
    runtimeEnv: {
      CHUNKS_AUTO_EMBEDDING: process.env.CHUNKS_AUTO_EMBEDDING !== '0',
      CHUNKS_AUTO_GEN_METADATA: process.env.CHUNKS_AUTO_GEN_METADATA !== '0',
      DOCUMENT_BODY_S3_ENABLED: process.env.DOCUMENT_BODY_S3_ENABLED === '1',
      EMBEDDING_BATCH_SIZE: process.env.EMBEDDING_BATCH_SIZE,
      EMBEDDING_CONCURRENCY: process.env.EMBEDDING_CONCURRENCY,

      NEXT_PUBLIC_S3_DOMAIN: process.env.NEXT_PUBLIC_S3_DOMAIN,
      NEXT_PUBLIC_S3_FILE_PATH: process.env.NEXT_PUBLIC_S3_FILE_PATH || DEFAULT_S3_FILE_PATH,

      S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
      S3_BUCKET: process.env.S3_BUCKET,
      S3_ENABLE_PATH_STYLE: process.env.S3_ENABLE_PATH_STYLE === '1',
      S3_ENDPOINT: process.env.S3_ENDPOINT,
      S3_INTERNAL_ENDPOINT: process.env.S3_INTERNAL_ENDPOINT || undefined,
      S3_PREVIEW_URL_EXPIRE_IN: parseInt(process.env.S3_PREVIEW_URL_EXPIRE_IN || '7200'),
      S3_PUBLIC_DOMAIN,
      S3_REGION: process.env.S3_REGION,
      S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
      S3_SET_ACL: process.env.S3_SET_ACL === '1',
    },
    server: {
      CHUNKS_AUTO_EMBEDDING: z.boolean(),
      CHUNKS_AUTO_GEN_METADATA: z.boolean(),
      /**
       * `1` stores page bodies over 512 KiB in S3 instead of the database row.
       * Off by default. Turn it on only once every server reads stored bodies;
       * turning it off again writes new saves inline, and stored bodies stay readable.
       */
      DOCUMENT_BODY_S3_ENABLED: z.boolean(),
      EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().default(50),
      EMBEDDING_CONCURRENCY: z.coerce.number().int().positive().default(10),

      // S3
      S3_ACCESS_KEY_ID: z.string().optional(),
      S3_BUCKET: z.string().optional(),
      S3_ENABLE_PATH_STYLE: z.boolean(),

      S3_ENDPOINT: z.string().url().optional(),
      /**
       * Endpoint the server uses for S3 requests when S3_ENDPOINT is only reachable from
       * browsers, e.g. a Docker Compose service name. Presigned URLs keep S3_ENDPOINT.
       */
      S3_INTERNAL_ENDPOINT: z.string().url().optional(),
      S3_PREVIEW_URL_EXPIRE_IN: z.number(),
      S3_PUBLIC_DOMAIN: z.string().optional(),
      S3_REGION: z.string().optional(),
      S3_SECRET_ACCESS_KEY: z.string().optional(),
      S3_SET_ACL: z.boolean(),
    },
  });
};

export const fileEnv = getFileConfig();
