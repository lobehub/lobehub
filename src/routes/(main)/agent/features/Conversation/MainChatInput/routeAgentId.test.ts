import { describe, expect, it } from 'vitest';

import { resolveRouteAgentId } from './routeAgentId';

describe('resolveRouteAgentId', () => {
  it('returns the route aid param on personal and workspace-prefixed agent routes', () => {
    expect(resolveRouteAgentId({ pathname: '/agent/agt_123', routeAid: 'agt_123' })).toBe(
      'agt_123',
    );
    expect(
      resolveRouteAgentId({ pathname: '/team-a/agent/agt_other', routeAid: 'agt_other' }),
    ).toBe('agt_other');
  });

  it('returns undefined when the matched route has no aid param, even if pathname contains /agent/', () => {
    expect(
      resolveRouteAgentId({ pathname: '/project/agent/topic/tpc_1', routeAid: undefined }),
    ).toBeUndefined();
    expect(
      resolveRouteAgentId({ pathname: '/team-a/project/agent/topic/tpc_1', routeAid: undefined }),
    ).toBeUndefined();
    expect(
      resolveRouteAgentId({ pathname: '/community/mcp/context7', routeAid: undefined }),
    ).toBeUndefined();
  });

  it('keeps the raw slug on main agent routes until AgentIdSync redirects', () => {
    expect(
      resolveRouteAgentId({
        pathname: '/team-a/agent/inbox',
        resolvedAgentId: 'agt_inbox',
        routeAid: 'inbox',
      }),
    ).toBe('inbox');
  });

  it('resolves slug aliases to the real agent id on popup routes where AgentIdSync is absent', () => {
    expect(
      resolveRouteAgentId({
        pathname: '/popup/agent/inbox',
        resolvedAgentId: 'agt_inbox',
        routeAid: 'inbox',
      }),
    ).toBe('agt_inbox');
    expect(
      resolveRouteAgentId({
        pathname: '/popup/agent/inbox',
        resolvedAgentId: undefined,
        routeAid: 'inbox',
      }),
    ).toBe('inbox');
  });
});
