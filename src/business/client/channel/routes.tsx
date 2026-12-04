import { type RouteObject } from 'react-router';

/** Top-level channel pages, mounted under the main layout. The default has none. */
export const channelRoutes: RouteObject[] = [];

/** Channel pages of one project's workspace, relative to `/project/:projectId`. The default has none. */
export const projectChannelRoutes: RouteObject[] = [];
