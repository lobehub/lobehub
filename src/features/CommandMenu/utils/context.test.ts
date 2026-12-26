import { describe, expect, it } from 'vitest';

import { detectContext, extractAgentId, stripWorkspacePrefix } from './context';

describe('stripWorkspacePrefix', () => {
  it('strips a leading workspace slug segment', () => {
    expect(stripWorkspacePrefix('/acme')).toBe('/');
    expect(stripWorkspacePrefix('/acme/agent/agt_123')).toBe('/agent/agt_123');
    expect(stripWorkspacePrefix('/acme/settings/general')).toBe('/settings/general');
  });

  it('leaves personal and reserved root paths untouched', () => {
    expect(stripWorkspacePrefix('/')).toBe('/');
    expect(stripWorkspacePrefix('/agent/agt_123')).toBe('/agent/agt_123');
    expect(stripWorkspacePrefix('/settings/common')).toBe('/settings/common');
    expect(stripWorkspacePrefix('/page/doc_789')).toBe('/page/doc_789');
  });
});

describe('extractAgentId', () => {
  it('extracts agent ids from personal and workspace routes', () => {
    expect(extractAgentId('/agent/agt_123')).toBe('agt_123');
    expect(extractAgentId('/agent/agt_123/tpc_456')).toBe('agt_123');
    expect(extractAgentId('/acme/agent/agt_123')).toBe('agt_123');
    expect(extractAgentId('/acme/agent/agt_123/tpc_456')).toBe('agt_123');
    expect(extractAgentId('/acme/agent/agt_123/tasks')).toBe('agt_123');
    expect(extractAgentId('/acme/agent/agt_123/task/T-1/slug')).toBe('agt_123');
    expect(extractAgentId('/acme/agent/agt_123/tpc_456/page/doc_789')).toBe('agt_123');
  });

  it('returns undefined when not inside an agent route', () => {
    expect(extractAgentId(null)).toBeUndefined();
    expect(extractAgentId('/')).toBeUndefined();
    expect(extractAgentId('/acme')).toBeUndefined();
    expect(extractAgentId('/acme/group/grp_123')).toBeUndefined();
  });
});

describe('detectContext', () => {
  it('detects agent context for base, topic, and nested sub-routes', () => {
    expect(detectContext('/agent/agt_123')).toBe('agent');
    expect(detectContext('/agent/agt_123/tpc_456')).toBe('agent');
    expect(detectContext('/agent/agt_123/tpc_456/page')).toBe('agent');
    expect(detectContext('/agent/agt_123/tpc_456/page/doc_789')).toBe('agent');
    expect(detectContext('/agent/agt_123/tasks')).toBe('agent');
    expect(detectContext('/agent/agt_123/docs/doc_1')).toBe('agent');
  });

  it('detects context across workspace-prefixed routes', () => {
    expect(detectContext('/acme')).toBe('general');
    expect(detectContext('/acme/agent/agt_123')).toBe('agent');
    expect(detectContext('/acme/agent/agt_123/tpc_456')).toBe('agent');
    expect(detectContext('/acme/agent/agt_123/tpc_456/page/doc_789')).toBe('agent');
    expect(detectContext('/acme/agent/agt_123/task/T-1')).toBe('agent');
    expect(detectContext('/acme/group/grp_123')).toBe('group');
    expect(detectContext('/acme/group/grp_123/tpc_456')).toBe('group');
    expect(detectContext('/acme/group/grp_123/profile')).toBe('group');
    expect(detectContext('/acme/page/doc_789')).toBe('page');
    expect(detectContext('/acme/resource/library/lib_1')).toBe('resource');
    expect(detectContext('/acme/settings/general')).toBe('settings');
    expect(detectContext('/acme/memory/identities')).toBe('memory');
    expect(detectContext('/acme/image')).toBe('painting');
    expect(detectContext('/acme/video')).toBe('video');
  });

  it('preserves page context for standalone page routes', () => {
    expect(detectContext('/page/doc_789')).toBe('page');
  });

  it('falls back to general for unknown routes', () => {
    expect(detectContext('/unknown')).toBe('general');
  });
});
