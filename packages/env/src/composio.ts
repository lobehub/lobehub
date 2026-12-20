import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface ProcessEnv {
      /**
       * Signing secret of the Composio webhook subscription that points at
       * `/api/composio/webhook` (`whsec_…` in the Composio dashboard). Absent
       * disables the ingress rather than accepting unsigned deliveries.
       */
      COMPOSIO_WEBHOOK_SECRET?: string;
    }
  }
}

export const composioEnv = createEnv({
  emptyStringAsUndefined: true,
  runtimeEnv: process.env,
  server: {
    COMPOSIO_WEBHOOK_SECRET: z.string().optional(),
  },
});
