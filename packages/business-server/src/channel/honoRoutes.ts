import type { Hono } from 'hono';

/** Registers the collaboration channel callbacks on the `/api/agent` app. The default adds none. */
export const registerChannelRoutes = (_app: Hono<any, any, any>): void => {};
