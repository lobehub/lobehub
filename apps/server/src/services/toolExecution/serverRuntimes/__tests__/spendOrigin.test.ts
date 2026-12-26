import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { buildToolSpendOrigin } from '../spendOrigin';

describe('buildToolSpendOrigin', () => {
  it('bills an ordinary run to its root agent', () => {
    expect(buildToolSpendOrigin({ billingAgentId: 'agt_public' })).toEqual({
      billingAgentId: 'agt_public',
    });
  });

  it('bills a share-visitor run to the share and projects only its ids', () => {
    expect(
      buildToolSpendOrigin({
        agentShareVisitor: {
          agentId: 'agt_shared',
          allowReadMemory: true,
          shareId: 'shr_1',
          visitorUserId: 'visitor-1',
        } as any,
        billingAgentId: 'agt_shared',
      }),
    ).toEqual({
      agentShare: { agentId: 'agt_shared', shareId: 'shr_1', visitorUserId: 'visitor-1' },
      trigger: RequestTrigger.AgentShare,
    });
  });

  it.each([null, 'visitor-workspace'])('keeps visitor funding separate in %s', (workspaceId) => {
    const ids = { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' };
    expect(
      buildToolSpendOrigin({
        agentShareVisitor: {
          ...ids,
          allowReadMemory: true,
          visitorScope: { provider: 'lobehub', workspaceId },
        },
        billingAgentId: 'agent',
      }),
    ).toEqual({ trigger: RequestTrigger.AgentShare, visitorShare: { ...ids, workspaceId } });
  });

  it('carries no origin for a run without either', () => {
    expect(buildToolSpendOrigin({})).toBeUndefined();
  });
});
