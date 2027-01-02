import { useEffect } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router';

import { useResolvedAgentRouteId } from '@/features/AgentRoute/useResolvedAgentRouteId';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useInitAgentConfig } from '@/hooks/useInitAgentConfig';

import { buildAgentSlugRedirectPath } from './buildAgentSlugRedirectPath';
import { useAgentIdStoreSync } from './useAgentIdStoreSync';

const AgentIdSync = () => {
  const params = useParams<{ aid?: string; topicId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useWorkspaceAwareNavigate();
  const location = useLocation();
  const { agentId: activeId, isSlugRoute, resolvedAgentId } = useResolvedAgentRouteId(params.aid);

  // Hydrate from the route-owning component. Parent layouts can retain stale
  // params while sibling navigation changes the active agent, which leaves
  // agents absent from the regular sidebar list (for example project
  // coordinators) without a config and renders an empty conversation.
  useInitAgentConfig(activeId);

  // Redirect slug URL to real agent ID URL, preserving child path, query string, and hash
  useEffect(() => {
    if (isSlugRoute && resolvedAgentId) {
      const target = buildAgentSlugRedirectPath({
        hash: location.hash,
        pathname: location.pathname,
        resolvedAgentId,
        routeAid: params.aid,
        search: searchParams.toString(),
      });
      navigate(target, { replace: true });
    }
  }, [
    isSlugRoute,
    resolvedAgentId,
    navigate,
    searchParams,
    location.pathname,
    location.hash,
    params.aid,
  ]);

  useAgentIdStoreSync({
    activeId,
    topicFromPath: params.topicId,
    topicFromQuery: searchParams.get('topic'),
  });

  return null;
};

export default AgentIdSync;
