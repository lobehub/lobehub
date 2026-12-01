import { type RouteObject } from 'react-router';

import { channelRouteMeta, channelSettingsRouteMeta } from '@/features/Channels/routeMeta';
import { dynamicElement, ErrorBoundary, redirectElement } from '@/utils/router';

export const BusinessDesktopRoutesWithMainLayout: RouteObject[] = [
  // Channels are listed in the home sidebar; a thread opens beside its Channel via `?thread=`,
  // or as the page at `threads/:threadId`.
  {
    children: [
      // No collection page: old `/channels` links return home, where the list lives.
      { element: redirectElement('..'), index: true },
      {
        // A thread opened as the page. The Channel page reads it from the path, so moving
        // between the thread beside the Channel and the thread page keeps the page mounted.
        children: [{ path: 'threads/:threadId' }],
        element: dynamicElement(
          () => import('@/routes/(main)/channels/[channelId]'),
          'Desktop > Channel',
          { preloadId: 'channels' },
        ),
        handle: { meta: channelRouteMeta },
        path: ':channelId',
      },
      {
        element: dynamicElement(
          () => import('@/routes/(main)/channels/[channelId]/settings'),
          'Desktop > Channel Settings',
          { preloadId: 'channels' },
        ),
        handle: { meta: channelSettingsRouteMeta },
        path: ':channelId/settings',
      },
    ],
    errorElement: <ErrorBoundary resetPath=".." />,
    path: 'channels',
  },
];
export const BusinessDesktopRoutesWithSettingsLayout: RouteObject[] = [];
export const BusinessDesktopRoutesWithoutMainLayout: RouteObject[] = [];
export const BusinessResourceRoutes: RouteObject[] = [];

/** Extra pages of one project's workspace, relative to `/project/:projectId`. */
export const BusinessProjectWorkspaceRoutes: RouteObject[] = [
  {
    // A thread opened as the page. The Channel page reads it from the path, so moving
    // between the thread beside the Channel and the thread page keeps the page mounted.
    children: [{ path: 'threads/:threadId' }],
    element: dynamicElement(
      () => import('@/routes/(main)/project/[projectId]/channels/[channelId]'),
      'Desktop > Project Channel',
      { preloadId: 'channels' },
    ),
    handle: { meta: channelRouteMeta },
    path: 'channels/:channelId',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/project/[projectId]/channels/[channelId]/settings'),
      'Desktop > Project Channel Settings',
      { preloadId: 'channels' },
    ),
    handle: { meta: channelSettingsRouteMeta },
    path: 'channels/:channelId/settings',
  },
];
