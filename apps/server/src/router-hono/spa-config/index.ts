import { Hono } from 'hono';

import { buildMainSpaConfig } from '@/libs/spaHtml/serverConfig';

const CACHE_CONTROL = 'public, max-age=0, s-maxage=60, stale-while-revalidate=600';

const app = new Hono().basePath('/webapi/spa-config');

app.get('/', async (c) =>
  c.json(await buildMainSpaConfig(), 200, { 'Cache-Control': CACHE_CONTROL }),
);

export default app;
