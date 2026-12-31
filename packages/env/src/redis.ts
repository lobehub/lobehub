import { type RedisConfig } from '@lobechat/types';
import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

const parseNumber = (value?: string) => {
  const parsed = Number.parseInt(value ?? '', 10);

  return Number.isInteger(parsed) ? parsed : undefined;
};

const parseRedisTls = (value?: string) => {
  if (!value) {
    return false;
  }

  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
};

export const getRedisEnv = () => {
  return createEnv({
    runtimeEnv: {
      // INTERNAL_REDIS_URL is the former name, still read so existing deployments keep Edge Config.
      CONFIG_REDIS_URL:
        process.env.CONFIG_REDIS_URL?.trim() || process.env.INTERNAL_REDIS_URL?.trim() || undefined,
      REDIS_DATABASE: parseNumber(process.env.REDIS_DATABASE),
      REDIS_PASSWORD: process.env.REDIS_PASSWORD,
      REDIS_PREFIX: process.env.REDIS_PREFIX || 'lobechat',
      REDIS_TLS: parseRedisTls(process.env.REDIS_TLS),
      REDIS_URL: process.env.REDIS_URL,
      REDIS_USERNAME: process.env.REDIS_USERNAME,
      AGENT_RUNTIME_REDIS_URL: process.env.AGENT_RUNTIME_REDIS_URL?.trim() || undefined,
    },
    server: {
      /**
       * A second Redis, reachable only on the private network, as `redis://` or
       * `rediss://` with credentials. Separate from REDIS_URL: none of the REDIS_*
       * options or the REDIS_PREFIX key prefix apply to it. Server-only. When set,
       * Edge Config items are read from it. Formerly INTERNAL_REDIS_URL (deprecated).
       */
      CONFIG_REDIS_URL: z.string().optional(),
      REDIS_DATABASE: z.number().int().optional(),
      REDIS_PASSWORD: z.string().optional(),
      REDIS_PREFIX: z.string(),
      REDIS_TLS: z.boolean().default(false),
      // NOTE: don't use z.string().url() because docker will pass empty string when not set
      REDIS_URL: z.string().optional(),
      REDIS_USERNAME: z.string().optional(),
      /**
       * The private-network Redis of the Go agent engine, as `redis://` or `rediss://` with
       * credentials. This server keeps the merge windows of webhooks in it. None of the REDIS_*
       * options or the REDIS_PREFIX key prefix apply to it. Server-only.
       */
      AGENT_RUNTIME_REDIS_URL: z.string().optional(),
    },
  });
};

export const redisEnv = getRedisEnv();

export const getRedisConfig = (): RedisConfig => {
  if (!redisEnv.REDIS_URL) {
    return {
      enabled: false,
      prefix: redisEnv.REDIS_PREFIX,
      tls: false,
      url: '',
    };
  }

  return {
    database: redisEnv.REDIS_DATABASE,
    enabled: true,
    password: redisEnv.REDIS_PASSWORD,
    prefix: redisEnv.REDIS_PREFIX,
    tls: redisEnv.REDIS_TLS,
    url: redisEnv.REDIS_URL,
    username: redisEnv.REDIS_USERNAME,
  };
};
