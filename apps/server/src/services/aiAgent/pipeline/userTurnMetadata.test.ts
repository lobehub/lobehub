import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { buildUserTurnMetadata } from './userTurnMetadata';

describe('buildUserTurnMetadata', () => {
  it('stores only the trigger for an ordinary chat turn', () => {
    expect(buildUserTurnMetadata({ trigger: RequestTrigger.Chat })).toEqual({
      trigger: RequestTrigger.Chat,
    });
  });

  it('stamps the verified source device', () => {
    expect(
      buildUserTurnMetadata({
        sourceDevice: { id: 'dev-1', name: 'MacBook', platform: 'darwin' },
        trigger: RequestTrigger.Chat,
      }),
    ).toEqual({
      sourceDevice: { id: 'dev-1', name: 'MacBook', platform: 'darwin' },
      trigger: RequestTrigger.Chat,
    });
  });

  it('never keeps a source device the composer metadata carried', () => {
    expect(
      buildUserTurnMetadata({
        composerMetadata: { sourceDevice: { id: 'forged' } } as any,
        trigger: RequestTrigger.Chat,
      }),
    ).not.toHaveProperty('sourceDevice');
  });

  it('stamps the server send time and never keeps one the composer metadata carried', () => {
    const sentAt = { time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' };
    expect(
      buildUserTurnMetadata({
        composerMetadata: { sentAt: { time: '2000-01-01T00:00:00+00:00', timezone: 'UTC' } } as any,
        sentAt,
        trigger: RequestTrigger.Chat,
      }),
    ).toEqual({ sentAt, trigger: RequestTrigger.Chat });
    expect(
      buildUserTurnMetadata({
        composerMetadata: { sentAt: { time: '2000-01-01T00:00:00+00:00', timezone: 'UTC' } } as any,
      }),
    ).not.toHaveProperty('sentAt');
  });

  it('drops a trigger outside RequestTrigger', () => {
    expect(buildUserTurnMetadata({ trigger: 'not-a-trigger' })).toEqual({});
  });

  it('persists the selected skills once each, so later turns can read them back', () => {
    expect(
      buildUserTurnMetadata({
        selectedSkillIds: ['ux-audit', 'agent-skills:review', 'ux-audit'],
        trigger: RequestTrigger.Chat,
      }),
    ).toEqual({
      selectedSkillIds: ['ux-audit', 'agent-skills:review'],
      trigger: RequestTrigger.Chat,
    });
  });

  it('omits an empty skill selection', () => {
    expect(buildUserTurnMetadata({ selectedSkillIds: [] })).not.toHaveProperty('selectedSkillIds');
  });

  it('persists the selected tools and agent-mention tool once each for later turns', () => {
    expect(
      buildUserTurnMetadata({
        hasMentionedAgents: true,
        selectedToolIds: ['lobe-web-browsing', 'xmind', 'lobe-web-browsing'],
        trigger: RequestTrigger.Chat,
      }),
    ).toEqual({
      selectedToolIds: ['lobe-web-browsing', 'xmind', 'lobe-agent-management'],
      trigger: RequestTrigger.Chat,
    });
  });

  it('omits an empty tool selection when no agents are mentioned', () => {
    expect(
      buildUserTurnMetadata({ hasMentionedAgents: false, selectedToolIds: [] }),
    ).not.toHaveProperty('selectedToolIds');
  });

  it('names the operation a steered message joined, or that it joined none', () => {
    expect(buildUserTurnMetadata({ steer: true, steerOperationId: 'op' })).toEqual({
      steer: true,
      steerOperationId: 'op',
    });
    expect(buildUserTurnMetadata({ steer: true })).toEqual({ steer: true, steerOperationId: null });
    expect(buildUserTurnMetadata({ steerOperationId: 'op' })).toEqual({});
  });
});
