import { describe, expect, it } from 'vitest';

import { resolvePreservedAgentUrl } from './usePreservedAgentUrl';

const resolve = (pathname: string, search?: string) =>
  resolvePreservedAgentUrl({ pathname, search }, 'agt_b');

describe('resolvePreservedAgentUrl', () => {
  it.each([
    'character',
    'channel',
    'channel/telegram',
    'engine',
    'knowledge/documents',
    'permission',
    'profile',
    'self-evolving',
    'share',
    'tasks',
    'topics',
  ])('changes only the agent id on /%s', (page) => {
    expect(resolve(`/agent/agt_a/${page}`)).toBe(`/agent/agt_b/${page}`);
  });

  it('recognises the page inside a workspace', () => {
    expect(resolve('/lobehub/agent/agt_a/character')).toBe('/agent/agt_b/character');
    expect(resolve('/lobehub/agent/agt_a/tpc_1')).toBe('/agent/agt_b');
  });

  it.each([
    ['', ''],
    ['/', ''],
    ['/tpc_abc', ''],
    // Imported topics can carry an id without the prefix.
    ['/V1StGXR8Z5jd', ''],
    ['/task/T-12/fix-the-login', '/tasks'],
    ['/goal/goal_1', '/goals'],
    ['/docs/V1StGXR8Z5jd', '/docs'],
    ['/skills/agd_1', '/skills'],
    ['/mail/msg_1', '/mail'],
    ['/self-evolving/3f0c9a52-7f1e-4c3a-9d0b-2f6f1f1c0a11/experience', '/self-evolving'],
  ])('drops the previous agent’s record from "%s"', (from, to) => {
    expect(resolve(`/agent/agt_a${from}`)).toBe(`/agent/agt_b${to}`);
  });

  it('keeps the query of a page, unless it points at a record', () => {
    expect(resolve('/agent/agt_a/tasks', '?collection=scheduled')).toBe(
      '/agent/agt_b/tasks?collection=scheduled',
    );
    expect(resolve('/agent/agt_a/knowledge/documents', '?q=Project+Notes')).toBe(
      '/agent/agt_b/knowledge/documents?q=Project+Notes',
    );
    expect(resolve('/agent/agt_a/share', '?tab=visitor&conversation=tpc_1')).toBe(
      '/agent/agt_b/share',
    );
    expect(resolve('/agent/agt_a', '?topic=tpc_1')).toBe('/agent/agt_b');
    expect(resolve('/agent/agt_a/tpc_1', '?view=wide')).toBe('/agent/agt_b');
  });

  it('opens the chat from anywhere outside an agent', () => {
    expect(resolve('/')).toBe('/agent/agt_b');
    expect(resolve('/settings/agent')).toBe('/agent/agt_b');
  });
});
