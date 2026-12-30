import { describe, expect, it } from 'vitest';

import { resolveRouteAgentId } from './routeAgentId';

describe('resolveRouteAgentId', () => {
  it('prefers the route param aid when available', () => {
    expect(resolveRouteAgentId('agt_123', '/acme/agent/inbox')).toBe('agt_123');
  });

  it('extracts agent id from personal /agent/:aid paths', () => {
    expect(resolveRouteAgentId(undefined, '/agent/agt_123')).toBe('agt_123');
    expect(resolveRouteAgentId(undefined, '/agent/inbox')).toBe('inbox');
    expect(resolveRouteAgentId(undefined, '/agent/agt_123/topic_1')).toBe('agt_123');
  });

  it('extracts agent id from workspace-prefixed /:slug/agent/:aid paths', () => {
    expect(resolveRouteAgentId(undefined, '/acme/agent/agt_123')).toBe('agt_123');
    expect(resolveRouteAgentId(undefined, '/acme/agent/inbox')).toBe('inbox');
    expect(resolveRouteAgentId(undefined, '/acme-team/agent/agt_123/topic_1')).toBe('agt_123');
  });

  it('returns undefined for unrelated paths', () => {
    expect(resolveRouteAgentId(undefined, '/community/mcp/context7')).toBeUndefined();
    expect(resolveRouteAgentId(undefined, undefined)).toBeUndefined();
  });
});
