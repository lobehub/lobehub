import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';

import { useAssistants } from './useAssistants';

/** Titles an assistant's skills by its name in the tab, Recent Pages and pins. */
const AssistantDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const assistant = useAssistants().find(({ id }) => id === params.agentId);
  usePublishDynamicRouteMeta({ title: assistant?.name }, onResolve);
  return null;
};

export default AssistantDynamicMeta;
