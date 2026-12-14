import { asyncRouter } from '@/server/routers/async';
import { lambdaRouter } from '@/server/routers/lambda';
import { mobileRouter } from '@/server/routers/mobile';
import { toolsRouter } from '@/server/routers/tools';

import { bootstrapServer } from './bootstrap';
import honoApp, { routeModuleLoaders, routeTemplates } from './index';
import { topLevelRouters } from './lifecycle/metrics/trpcRouters';
import { startStandalone } from './startStandalone';

await bootstrapServer();

void startStandalone(honoApp, {
  lifecycle: {
    routeTemplates,
    trpcRouters: {
      async: topLevelRouters(asyncRouter),
      lambda: topLevelRouters(lambdaRouter),
      mobile: topLevelRouters(mobileRouter),
      tools: topLevelRouters(toolsRouter),
    },
  },
  routeLoaders: routeModuleLoaders,
}).catch((error) => {
  console.error('Failed to start Hono runtime:', error);
  process.exitCode = 1;
});
