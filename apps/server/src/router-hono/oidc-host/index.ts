import { HostService } from '@lobechat/proto/oidc';
import { createGoHost } from '@lobechat/proto/server';
import { Hono } from 'hono';

import { authEnv } from '@/envs/auth';
import { oidcHost } from '@/server/services/oidc/host';

export const OIDC_HOST_PATH = '/api/oidc-host';

/**
 * The internal API that the OIDC service calls. It tells who a user is, so without a credential
 * in the settings it does not exist.
 */
const app = new Hono();

let handler: ReturnType<typeof createGoHost> | undefined;

app.post(`${OIDC_HOST_PATH}/*`, (c) => {
  const token = authEnv.OIDC_SERVICE_HOST_TOKEN;
  if (!token) return c.notFound();

  handler ??= createGoHost({
    basePath: OIDC_HOST_PATH,
    routes: (router) => router.service(HostService, oidcHost),
    token,
  });
  return handler(c.req.raw);
});

export default app;
