import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acquireAgentRunSlot,
  rebindAgentRunSlot,
  releaseAgentRunSlot,
  renewAgentRunSlot,
} from './runSlots';

const personal = vi.hoisted(() => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(async () => {}),
  releaseAgentRunSlot: vi.fn(async () => {}),
  renewAgentRunSlot: vi.fn(async () => {}),
}));
const workspace = vi.hoisted(() => ({
  acquireWorkspaceAgentRunSlot: vi.fn(async () => ({ acquired: false })),
  rebindWorkspaceAgentRunSlot: vi.fn(async () => {}),
  releaseWorkspaceAgentRunSlot: vi.fn(async () => {}),
  renewWorkspaceAgentRunSlot: vi.fn(async () => false),
}));
vi.mock('@/business/server/agent-run/runConcurrency', () => personal);
vi.mock('@/business/server/agent-run/workspaceRunConcurrency', () => workspace);

const useOwner = async (owner: { userId: string; workspaceId?: string | null }) => ({
  acquired: await acquireAgentRunSlot({ enforce: true, holderId: 'a', owner }),
  bound: await rebindAgentRunSlot(owner, 'a', 'b'),
  freed: await releaseAgentRunSlot(owner, 'b'),
  renewed: await renewAgentRunSlot(owner, 'b', { parked: true }),
});

describe('run slots by owner', () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps a Workspace run's slot in the Workspace, never on the member", async () => {
    const result = await useOwner({ userId: 'u1', workspaceId: 'w1' });

    expect(result).toMatchObject({ acquired: { acquired: false }, renewed: false });
    expect(workspace.acquireWorkspaceAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: 'a',
      userId: 'u1',
      workspaceId: 'w1',
    });
    expect(workspace.rebindWorkspaceAgentRunSlot).toHaveBeenCalledWith('w1', 'a', 'b');
    expect(workspace.renewWorkspaceAgentRunSlot).toHaveBeenCalledWith('w1', 'b', { parked: true });
    expect(workspace.releaseWorkspaceAgentRunSlot).toHaveBeenCalledWith('w1', 'b');
    for (const hook of Object.values(personal)) expect(hook).not.toHaveBeenCalled();
  });

  it("keeps a personal run's slot on the user", async () => {
    const result = await useOwner({ userId: 'u1', workspaceId: null });

    expect(result).toMatchObject({ acquired: { acquired: true }, renewed: true });
    expect(personal.acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: 'a',
      userId: 'u1',
    });
    expect(personal.rebindAgentRunSlot).toHaveBeenCalledWith('u1', 'a', 'b');
    expect(personal.renewAgentRunSlot).toHaveBeenCalledWith('u1', 'b');
    expect(personal.releaseAgentRunSlot).toHaveBeenCalledWith('u1', 'b');
    for (const hook of Object.values(workspace)) expect(hook).not.toHaveBeenCalled();
  });
});
