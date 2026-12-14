import './polyfills';

import { Hono } from 'hono';

import { requestScope } from '../utils/requestScope';
import acceptanceReview from './acceptance-review';
import agent from './agent';
import composio from './composio';
import device from './device';
import devtools from './devtools';
import { compileRouteModules, fileRoutes, type RouteModule } from './fileRoutes';
import { oidcSignInGate } from './oidcSignInGate';
import spa from './spa';
import { siteRules } from './spa/siteRules';
import trpcAsync from './trpc/async';
import trpcLambda from './trpc/lambda';
import trpcMobile from './trpc/mobile';
import trpcTools from './trpc/tools';
import webhooks from './webhooks';
import workflows from './workflows';

const app = new Hono();

app.use('*', requestScope());
app.use('*', siteRules());

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: '@lobechat/server',
  }),
);

app.all('/api/agent', (c) => agent.fetch(c.req.raw));
app.all('/api/agent/*', (c) => agent.fetch(c.req.raw));
app.all('/api/acceptance-review/*', (c) => acceptanceReview.fetch(c.req.raw));
app.all('/api/composio/*', (c) => composio.fetch(c.req.raw));
app.all('/api/dev/*', (c) => devtools.fetch(c.req.raw));
app.all('/api/device/managed/*', (c) => device.fetch(c.req.raw));
app.all('/api/webhooks/*', (c) => webhooks.fetch(c.req.raw));
app.all('/api/workflows', (c) => workflows.fetch(c.req.raw));
app.all('/api/workflows/*', (c) => workflows.fetch(c.req.raw));
app.all('/trpc/async/*', (c) => trpcAsync.fetch(c.req.raw));
app.all('/trpc/lambda/*', (c) => trpcLambda.fetch(c.req.raw));
app.all('/trpc/mobile/*', (c) => trpcMobile.fetch(c.req.raw));
app.all('/trpc/tools/*', (c) => trpcTools.fetch(c.req.raw));

app.use('/oidc/*', oidcSignInGate());
app.use(
  '*',
  fileRoutes(
    compileRouteModules(
      // Globs skip dot directories unless a pattern names them.
      import.meta.glob<RouteModule>([
        '../routeHandlers/**/route.ts',
        '../routeHandlers/.well-known/**/route.ts',
      ]),
      '../routeHandlers',
    ),
  ),
);

app.route('/', spa);

export default app;
