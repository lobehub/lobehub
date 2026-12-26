import { describe, expect, it, vi } from 'vitest';

import {
  resolveAgentConfigWrite,
  withAgentConfigWriteLock,
} from '@/business/server/agent-share/agentConfig';
import * as gateSlot from '@/business/server/agent-share/gate';
import * as runtimeSlot from '@/business/server/agent-share/runtime';

import type { AgentShareGate } from './types';

const visitor = { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' };
const gate: AgentShareGate = {
  ...visitor,
  canUseDevice: true,
  shareConfig: { skillGrants: ['skill'], toolGrants: [{ identifier: 'tool' }] },
};
const toolSet = {} as Parameters<typeof gateSlot.applyShareGateToToolSet>[0];
const db = {} as Parameters<typeof runtimeSlot.isShareRunStillAuthorized>[0];

describe('agent sharing on a deployment that does not ship it', () => {
  it('grants a visitor run nothing, even when its gate lists grants', () => {
    expect(gateSlot.filterPluginsByShareGate(['tool'], gate)).toEqual([]);
    expect(gateSlot.filterSkillsByShareGate(['skill'], gate)).toEqual([]);
    expect(gateSlot.getShareGrantActivatedPluginIds(gate)).toEqual([]);
    expect(gateSlot.getShareGrantedExtensionIds(gate).size).toBe(0);
    expect(gateSlot.shareGateGrantsCloudSandbox(gate)).toBe(false);
    expect(gateSlot.isShareBlockedBuiltinDispatch(visitor, 'tool', 'api')).toBe(true);
  });

  it('refuses to assemble a visitor run', () => {
    expect(() => gateSlot.applyShareGateToToolSet(toolSet, gate)).toThrow('not available');
    expect(() => gateSlot.applyShareGateToActivator(toolSet)).toThrow('not available');
  });

  it('refuses to start, restore or continue a visitor run', async () => {
    const scope = { agent: { autoSkillIds: [], disabledPluginIds: [] }, db, userId: 'creator-1' };
    const write = {
      agentId: 'agent-1',
      db,
      expectedShareId: 'share-1',
      ownerId: 'creator-1',
      visitorUserId: 'visitor-1',
    };

    await expect(runtimeSlot.resolveShareAutoAgentGrants(gate, scope)).rejects.toThrow();
    await expect(runtimeSlot.restoreShareGate(visitor, scope)).rejects.toThrow();
    await expect(runtimeSlot.reserveShareVisitorTopic(write, {} as never)).rejects.toThrow();
    await expect(runtimeSlot.reserveShareVisitorTurn(write, {} as never)).rejects.toThrow();
    await expect(runtimeSlot.isShareRunStillAuthorized(db, visitor)).resolves.toBe(false);
  });

  it('leaves an agent config write alone', async () => {
    const value = { model: 'any-model' };
    const write = vi.fn(async () => 'saved');

    await expect(
      withAgentConfigWriteLock({ agentId: 'agent-1', db, userId: 'user-1', value }, write),
    ).resolves.toBe('saved');
    expect(write).toHaveBeenCalledWith(db);
    await expect(
      resolveAgentConfigWrite({
        agentId: 'agent-1',
        db,
        resolveModelSelection: vi.fn(),
        userId: 'user-1',
        value,
      }),
    ).resolves.toBe(value);
  });
});
