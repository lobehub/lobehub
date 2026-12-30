import { Hono } from 'hono';

import { noStore } from '../middlewares/noStore';
import { composioOAuthCallback } from './handlers/oauthCallback';
import { composioOAuthStart } from './handlers/oauthStart';

const app = new Hono().basePath('/api/composio');

app.use('*', noStore());

app.get('/oauth/callback', composioOAuthCallback);
app.get('/oauth/start', composioOAuthStart);

export default app;
