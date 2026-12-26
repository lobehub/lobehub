import { LOCAL_SKILL_AGENTS } from '@lobechat/heterogeneous-agents/localSkillAgents';
import { SkillsIcon } from '@lobehub/ui/icons';
import { CloudIcon, StoreIcon } from 'lucide-react';
import { lazy } from 'react';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';

const LocalAgentDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const agent = LOCAL_SKILL_AGENTS.find(({ id }) => id === params.agent);
  usePublishDynamicRouteMeta({ title: agent?.name }, onResolve);
  return null;
};

export const skillLibraryRouteMeta = routeMeta({
  icon: SkillsIcon,
  titleKey: 'navigation.skillLibrary',
});

export const skillInstallRouteMeta = routeMeta({
  icon: StoreIcon,
  titleKey: 'navigation.skillInstall',
});

export const skillSyncRouteMeta = routeMeta({
  icon: CloudIcon,
  titleKey: 'navigation.skillSync',
});

export const localAgentSkillsRouteMeta = routeMeta({
  DynamicMeta: LocalAgentDynamicMeta,
  icon: SkillsIcon,
  titleKey: 'navigation.skillLibrary',
});

export const assistantSkillsRouteMeta = routeMeta({
  // Lazy: routes are in the first screen's bundle, and the stores it reads are not.
  DynamicMeta: lazy(() => import('./AssistantDynamicMeta')),
  icon: SkillsIcon,
  titleKey: 'navigation.skillLibrary',
});
