import app from '@/server/router-hono/spa-config';

export const GET = (request: Request) => app.fetch(request);
