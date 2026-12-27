// Fixture: a Hono route answers 502 itself and forwards a provider's failing
// status as is, so a provider 504 reaches the CDN as the app's own 504.
import { Hono } from 'hono';

import { requireAuth } from '../middleware/auth';
import { getProviderEndpoint } from '../services/provider';

const app = new Hono();

app.post('/images/generations', requireAuth, async (c) => {
  const endpoint = await getProviderEndpoint(c.get('userId'));
  if (!endpoint) {
    // alint-expect
    return c.json({ error: { message: 'No image provider configured' } }, 502);
  }

  const upstream = await fetch(endpoint.url, {
    body: JSON.stringify(await c.req.json()),
    headers: { 'authorization': `Bearer ${endpoint.apiKey}`, 'content-type': 'application/json' },
    method: 'POST',
  });

  if (!upstream.ok) {
    const detail = await upstream.text();
    // alint-expect
    return new Response(JSON.stringify({ error: { message: detail } }), {
      status: upstream.status,
    });
  }

  return c.json(await upstream.json());
});

export default app;
