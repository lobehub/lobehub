// @vitest-environment node
import type { AgentState } from '@lobechat/agent-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RUN_SLOT_RENEW_MS, startRunSlotLease } from './runSlotLease';

const renewAgentRunSlot = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/server/services/agentRuntime/runSlots', () => ({ renewAgentRunSlot }));

describe('run slot lease', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([null, 'conversation'])(
    'keeps renewing the visitor scope %s until the step exits',
    (workspaceId) => {
      vi.useFakeTimers();
      const shareVisitor = {
        agentId: 'agent',
        shareId: 'share',
        visitorScope: { provider: 'p', workspaceId },
        visitorUserId: 'visitor',
      };
      const state = {
        operationId: 'op',
        principal: { actor: { shareVisitor } },
      } as AgentState;
      const stop = startRunSlotLease({ userId: 'creator', workspaceId: 'creator-ws' }, state);
      vi.advanceTimersByTime(RUN_SLOT_RENEW_MS);
      stop();
      vi.advanceTimersByTime(RUN_SLOT_RENEW_MS);
      const owner = { userId: 'visitor', workspaceId };
      expect(renewAgentRunSlot.mock.calls).toEqual([
        [owner, 'op'],
        [owner, 'op'],
      ]);
    },
  );
});
