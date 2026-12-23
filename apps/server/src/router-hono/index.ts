import './polyfills';

import { Hono } from 'hono';

import { honoExtensions } from '@/server/router-hono/extensions';

import { requestScope } from '../utils/requestScope';
import acceptanceReview from './acceptance-review';
import agent from './agent';
import { agentLoop, loopModelGateway } from './agentLoop';
import agentLoopApi from './agentLoopApi';
import composio from './composio';
import device from './device';
import devtools from './devtools';
import { compileRouteTrees, fileRoutes, type RouteModule, routePathOf } from './fileRoutes';
import { oidcSignInGate } from './oidcSignInGate';
import spa from './spa';
import seoRoutes from './spa/seoRoutes';
import { siteRules } from './spa/siteRules';
import trpcAsync from './trpc/async';
import trpcLambda from './trpc/lambda';
import trpcMobile from './trpc/mobile';
import trpcTools from './trpc/tools';
import webhooks from './webhooks';
import workflows from './workflows';

const ROUTE_HANDLERS_ROOT = '../routeHandlers';

const ossRouteModules = import.meta.glob('../routeHandlers/**/route.ts') as Record<
  string,
  () => Promise<RouteModule>
>;

const routeTrees = [
  { modules: ossRouteModules, root: ROUTE_HANDLERS_ROOT },
  ...(honoExtensions.routes ? [honoExtensions.routes] : []),
];

export const routeModuleLoaders = Object.assign(
  {},
  ...routeTrees.map((tree) => tree.modules),
) as Record<string, () => Promise<RouteModule>>;

export const routeTemplates = [
  '/health',
  '/lobehub.loop.v1.ActionService/[...route]',
  '/lobehub.loop.v1.TraceService/[...route]',
  '/lobehub.loop.v1.LeaseService/[...route]',
  '/lobehub.loop.v1.AdapterService/[...route]',
  '/internal/llm/[protocol]',
  '/api/loop/v1/[...route]',
  '/api/agent/[[...route]]',
  '/api/acceptance-review/[...route]',
  '/api/composio/[...route]',
  '/api/dev/[...route]',
  '/api/device/managed/[...route]',
  '/api/webhooks/[...route]',
  '/api/workflows/[[...route]]',
  ...honoExtensions.mounts.map((mount) => mount.template),
  ...routeTrees.flatMap(({ modules, root }) =>
    Object.keys(modules).map((file) => routePathOf(file, root)),
  ),
];

const app = new Hono();

app.use('*', requestScope());
for (const middleware of honoExtensions.middleware) app.use('*', middleware);
app.use('*', siteRules());

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: '@lobechat/server',
  }),
);

app.post('/lobehub.loop.v1.ActionService/*', agentLoop);
app.post('/lobehub.loop.v1.TraceService/*', agentLoop);
app.post('/lobehub.loop.v1.LeaseService/*', agentLoop);
app.post('/lobehub.loop.v1.AdapterService/*', agentLoop);
app.post('/internal/llm/:protocol', loopModelGateway);

// File routes come before the mounted apps so the hosted build can claim paths under them.
app.use('/oidc/*', oidcSignInGate());
app.use('*', fileRoutes(compileRouteTrees(routeTrees)));

for (const { app: mounted, path } of honoExtensions.mounts) {
  app.all(path, (c) => mounted.fetch(c.req.raw));
  app.all(`${path}/*`, (c) => mounted.fetch(c.req.raw));
}

app.route('/api/loop/v1', agentLoopApi);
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

app.route('/', seoRoutes);
app.route('/', spa);

export default app;
