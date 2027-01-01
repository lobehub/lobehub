import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface ProcessEnv {
      /**
       * Internal address of the API service written in Go (see `go/README.md`), such as
       * `http://api:3314`. When set, this server passes on every request below `/rpc` to it, and
       * Labs offers users to send there what it can answer. Enhanced account security needs it,
       * because only this service registers the keys of devices. The service checks the
       * tokens of the OIDC service, so `OIDC_SERVICE_URL` has to be set too.
       */
      GO_API_URL?: string;
    }
  }
}

export const getGoApiEnv = () =>
  createEnv({
    runtimeEnv: { GO_API_URL: process.env.GO_API_URL?.trim() || undefined },
    server: { GO_API_URL: z.string().url().optional() },
  });

export const goApiEnv = getGoApiEnv();
