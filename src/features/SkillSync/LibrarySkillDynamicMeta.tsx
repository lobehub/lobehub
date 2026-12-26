import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { useToolStore } from '@/store/tool';

/** Titles a library skill's tab, Recent Pages and pins by its own name. */
const LibrarySkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const { data } = useToolStore((s) => s.useFetchAgentSkillDetail)(params.id);
  usePublishDynamicRouteMeta({ title: data?.skillDetail?.name }, onResolve);
  return null;
};

export default LibrarySkillDynamicMeta;
