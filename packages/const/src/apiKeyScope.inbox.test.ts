import { describe, expect, it } from 'vitest';

import {
  agentInboxScope,
  hasApiKeyScope,
  isFullAccessApiKey,
  isValidApiKeyScope,
  resolveAgentInboxAgentId,
} from './apiKeyScope';

describe('agent inbox scope', () => {
  it('names the agent an inbox key speaks for', () => {
    expect(resolveAgentInboxAgentId([agentInboxScope('agt_dot')])).toBe('agt_dot');
    expect(resolveAgentInboxAgentId(['agent:read'])).toBeUndefined();
    expect(resolveAgentInboxAgentId(null)).toBeUndefined();
    expect(resolveAgentInboxAgentId(['agent-inbox:'])).toBeUndefined();
  });

  it('cannot be issued through the API key catalog and grants no catalog scope', () => {
    const scopes = [agentInboxScope('agt_dot')];
    expect(isValidApiKeyScope(scopes[0])).toBe(false);
    expect(isFullAccessApiKey(scopes)).toBe(false);
    expect(hasApiKeyScope(scopes, 'agent:read')).toBe(false);
    expect(hasApiKeyScope(scopes, 'chat:write')).toBe(false);
  });
});
