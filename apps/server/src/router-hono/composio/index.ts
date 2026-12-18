import { Hono } from 'hono';

import { noStore } from '../middlewares/noStore';
import { composioOAuthCallback } from './handlers/oauthCallback';
import { composioWebhook } from './handlers/webhook';

const app = new Hono().basePath('/api/composio');

app.use('*', noStore());

// Where Composio lands the user after the provider round-trip. Writes the
// finished connection server-side before closing the popup.
app.get('/oauth/callback', composioOAuthCallback);

// Where Composio reports a connection changing state on its own (authorized in
// another tab or device, revoked, expired). Signature-verified, idempotent.
app.post('/webhook', composioWebhook);

export default app;
