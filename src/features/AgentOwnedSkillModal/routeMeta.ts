import { SparklesIcon } from 'lucide-react';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';

/** Titles a skill page's tab, Recent Pages and pins by the skill's own name. */
const SkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const { data } = useClientDataSWR(
    params.id ? ['agent-owned-skill-locate', params.id] : null,
    () => agentSkillService.locateAgentOwned(params.id!),
  );
  usePublishDynamicRouteMeta({ title: data?.name }, onResolve);
  return null;
};

export const skillPageRouteMeta = routeMeta({
  DynamicMeta: SkillDynamicMeta,
  icon: SparklesIcon,
  titleKey: 'navigation.skills',
});
