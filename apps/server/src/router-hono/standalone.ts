import { honoExtensions } from '@/server/router-hono/extensions';
import { asyncRouter } from '@/server/routers/async';
import { lambdaRouter } from '@/server/routers/lambda';
import { mobileRouter } from '@/server/routers/mobile';
import { toolsRouter } from '@/server/routers/tools';
import { waitForOidcService } from '@/server/services/oidc/ready';

import { bootstrapServer } from './bootstrap';
import honoApp, { routeModuleLoaders, routeTemplates } from './index';
import { createInternalRpc, createInternalTlsRpc } from './internal-rpc';
import { topLevelRouters } from './lifecycle/metrics/trpcRouters';
import { startStandalone } from './startStandalone';

await honoExtensions.bootstrap?.();
await bootstrapServer(process.env, { registerTelemetry: honoExtensions.registerTelemetry });

void startStandalone(honoApp, {
  internalRpc: createInternalRpc(),
  internalTlsRpc: createInternalTlsRpc(),
  lifecycle: {
    readyWhen: waitForOidcService,
    routeTemplates,
    trpcRouters: {
      async: topLevelRouters(asyncRouter),
      lambda: topLevelRouters(lambdaRouter),
      mobile: topLevelRouters(mobileRouter),
      tools: topLevelRouters(toolsRouter),
      ...honoExtensions.lifecycle?.trpcRouters,
    },
    extendMetrics: honoExtensions.lifecycle?.extendMetrics,
  },
  routeLoaders: routeModuleLoaders,
}).catch((error) => {
  console.error('Failed to start Hono runtime:', error);
  process.exit(1);
});
