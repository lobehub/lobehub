import { describe, expect, it } from 'vitest';

import { resolveTopicOwner, type TopicOwnerRow } from './resolveTopicOwner';

const row = (fields: Partial<TopicOwnerRow>) =>
  ({ createdAt: 0, id: 'tpc_1', title: 't', updatedAt: 0, ...fields }) as TopicOwnerRow;

describe('resolveTopicOwner', () => {
  it('reads the agent from the topic detail', () => {
    expect(resolveTopicOwner(row({ agentId: 'agt_1' }), undefined)).toEqual({
      agentId: 'agt_1',
      kind: 'agent',
    });
  });

  it('sends a group topic to its group, even when it names an agent', () => {
    expect(resolveTopicOwner(row({ agentId: 'agt_1', groupId: 'grp_1' }), undefined)).toEqual({
      groupId: 'grp_1',
      kind: 'group',
    });
  });

  it('lets the detail win over the Recent row', () => {
    expect(
      resolveTopicOwner(row({ agentId: 'agt_2' }), {
        agentId: 'agt_1',
        routePath: '/agent/agt_1/tpc_1',
      }),
    ).toEqual({ agentId: 'agt_2', kind: 'agent' });
  });

  it('answers from the Recent row before the detail arrives', () => {
    expect(
      resolveTopicOwner(undefined, { agentId: 'agt_1', routePath: '/agent/agt_1/tpc_1' }),
    ).toEqual({ agentId: 'agt_1', kind: 'agent' });
    expect(
      resolveTopicOwner(undefined, { agentId: null, routePath: '/group/grp_1/tpc_1' }),
    ).toEqual({ groupId: 'grp_1', kind: 'group' });
  });

  it('has no owner for a row without agent or group', () => {
    expect(resolveTopicOwner(row({}), { agentId: null, routePath: '/' })).toBeUndefined();
    expect(resolveTopicOwner(undefined, undefined)).toBeUndefined();
  });
});
