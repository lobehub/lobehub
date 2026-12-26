'use client';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import { useRouteTopicTitle } from '@/features/RouteMeta/useRouteTopicTitle';
import { useRouteWorkspaceId } from '@/features/RouteMeta/workspaceScope';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';

/** Titles a standalone topic tab with the topic; nothing until its row is loaded. */
const TopicDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const routeWorkspaceId = useRouteWorkspaceId(params);
  const title = useRouteTopicTitle(params.topicId, routeWorkspaceId);

  usePublishDynamicRouteMeta({ title: title || undefined }, onResolve);

  return null;
};

export default TopicDynamicMeta;
