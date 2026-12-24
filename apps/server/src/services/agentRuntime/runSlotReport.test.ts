import { beforeEach, describe, expect, it, vi } from 'vitest';

import { endExternalRunSlot, signalExternalRunSlot } from './runSlotReport';

const slots = vi.hoisted(() => ({ releaseAgentRunSlot: vi.fn(), renewAgentRunSlot: vi.fn() }));

vi.mock('@/business/server/agent-run/runConcurrency', () => slots);

const owner = { userId: 'u1', workspaceId: 'ws_1' };
const run = { ...owner, operationId: 'op_1' };

describe('external run slot', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    slots.renewAgentRunSlot.mockResolvedValue(true);
  });

  it('parks the slot while the run waits and takes it back when it works', async () => {
    await signalExternalRunSlot({ ...run, state: 'waiting' });
    await signalExternalRunSlot({ ...run, state: 'working' });
    await signalExternalRunSlot(run);

    expect(slots.renewAgentRunSlot.mock.calls).toEqual([
      [owner, 'op_1', { parked: true }],
      [owner, 'op_1', { parked: false }],
      [owner, 'op_1', { parked: undefined }],
    ]);
  });

  it("keeps the parent's slot for a sub-agent, which holds none", async () => {
    slots.renewAgentRunSlot.mockResolvedValueOnce(false);
    await signalExternalRunSlot({ ...run, readParentOperationId: async () => 'op_parent' });

    expect(slots.renewAgentRunSlot).toHaveBeenLastCalledWith(owner, 'op_parent');
  });

  it('leaves personal runs alone', async () => {
    await signalExternalRunSlot({ operationId: 'op_1', userId: 'u1' });
    await endExternalRunSlot({ operationId: 'op_1', userId: 'u1' });

    expect(slots.renewAgentRunSlot).not.toHaveBeenCalled();
    expect(slots.releaseAgentRunSlot).not.toHaveBeenCalled();
  });

  it('never fails the run it reports for', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    slots.renewAgentRunSlot.mockRejectedValue(new Error('redis'));
    slots.releaseAgentRunSlot.mockRejectedValue(new Error('redis'));

    await expect(signalExternalRunSlot(run)).resolves.toBeUndefined();
    await expect(endExternalRunSlot(run)).resolves.toBeUndefined();
  });
});
