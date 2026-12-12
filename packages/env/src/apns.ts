import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface ProcessEnv {
      APNS_KEY_ID?: string;
      /** Contents of the team's .p8 auth key; escaped `\n` is accepted. */
      APNS_PRIVATE_KEY?: string;
      APNS_TEAM_ID?: string;
    }
  }
}

export const getApnsEnv = () =>
  createEnv({
    runtimeEnv: {
      APNS_KEY_ID: process.env.APNS_KEY_ID,
      APNS_PRIVATE_KEY: process.env.APNS_PRIVATE_KEY,
      APNS_TEAM_ID: process.env.APNS_TEAM_ID,
    },
    server: {
      APNS_KEY_ID: z.string().optional(),
      APNS_PRIVATE_KEY: z.string().optional(),
      APNS_TEAM_ID: z.string().optional(),
    },
  });
