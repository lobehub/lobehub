import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BriefModel } from '@/database/models/brief';

import { briefRuntime } from '../brief';

vi.mock('@/database/models/brief');
vi.mock('@/database/models/task');

describe('briefRuntime', () => {
  const create = vi.fn();

  beforeEach(() => {
    create.mockReset();
    vi.mocked(BriefModel).mockImplementation(function () {
      return { create } as never;
    });
  });

  it('validates a trashed task before writing when workspace context is present', async () => {
    const limit = vi.fn().mockResolvedValue([]);
    const serverDB = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })),
      })),
    };
    const runtime = briefRuntime.factory({
      agentId: 'agent-1',
      serverDB,
      taskId: 'trashed-task',
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as never);

    await expect(
      runtime.createBrief({
        summary: 'Must not persist',
        title: 'Blocked brief',
        type: 'info',
      }),
    ).rejects.toThrow('missing or trashed task trashed-task');
    expect(create).not.toHaveBeenCalled();
  });

  it('stores advice, evidence and draft of a decision brief in metadata.decision', async () => {
    create.mockResolvedValue({ id: 'brief-1' });
    const runtime = briefRuntime.factory({
      agentId: 'agent-1',
      serverDB: {},
      userId: 'user-1',
    } as never);

    await runtime.createBrief({
      draft: { label: 'PR comment', text: 'Closing in favour of #24748.' },
      recommendedAction: 'approve',
      refs: [{ title: 'release: v2.4.0', type: 'pr', url: 'https://github.com/o/r/pull/1' }],
      suggestion: 'Approve; I will watch canary.',
      summary: 'Release PR is green but blocked on review.',
      title: 'Approve 24765?',
      type: 'decision',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          decision: {
            draft: { label: 'PR comment', text: 'Closing in favour of #24748.' },
            recommendedAction: 'approve',
            refs: [{ title: 'release: v2.4.0', type: 'pr', url: 'https://github.com/o/r/pull/1' }],
            suggestion: 'Approve; I will watch canary.',
          },
        },
      }),
    );
  });

  it('keeps decision fields off other brief types', async () => {
    create.mockResolvedValue({ id: 'brief-2' });
    const runtime = briefRuntime.factory({
      agentId: 'agent-1',
      serverDB: {},
      userId: 'user-1',
    } as never);

    await runtime.createBrief({
      suggestion: 'ignored',
      summary: 'Done.',
      title: 'Report',
      type: 'insight',
    });

    expect(create.mock.calls[0][0]).not.toHaveProperty('metadata');
  });
});
