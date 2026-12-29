import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BriefModel } from '@/database/models/brief';
import { MessageModel } from '@/database/models/message';

import { briefRuntime } from '../brief';

vi.mock('@/database/models/brief');
vi.mock('@/database/models/message', () => ({ MessageModel: vi.fn() }));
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

  it('stores the points of a decision and what each answer means', async () => {
    create.mockResolvedValue({ id: 'brief-1' });
    const runtime = briefRuntime.factory({
      agentId: 'agent-1',
      serverDB: {},
      userId: 'user-1',
    } as never);
    const points = [{ label: 'If not', text: 'Long chats still stop.' }];
    const actions = [
      { key: 'ours', label: 'Ours', note: 'One check left', points, type: 'resolve' },
      { key: 'theirs', label: 'Theirs', note: 'Seven checks fail', type: 'resolve' },
    ];

    await runtime.createBrief({
      actions,
      points,
      summary: 'Both change the same place.',
      title: 'Which fix should we keep?',
      type: 'decision',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ actions, metadata: { decision: { points } } }),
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

  describe('card', () => {
    const listToolStatesByOperationId = vi.fn();
    const drawn = (component: Record<string, unknown>) => ({
      surface: {
        operations: [
          {
            updateComponents: { components: [{ id: 'root', ...component }], surfaceId: 'rate' },
            version: '1.0',
          },
        ],
        surfaceId: 'rate',
      },
    });
    const report = { summary: 'Over the line.', title: 'Failure rate', type: 'insight' };
    const createBrief = (args: Record<string, unknown>) =>
      briefRuntime
        .factory({
          agentId: 'agent-1',
          operationId: 'op-1',
          serverDB: {},
          topicId: 'tpc-1',
          userId: 'user-1',
        } as never)
        .createBrief({ ...report, ...args });

    beforeEach(() => {
      create.mockResolvedValue({ id: 'brief-3' });
      listToolStatesByOperationId.mockReset();
      vi.mocked(MessageModel).mockImplementation(function () {
        return { listToolStatesByOperationId } as never;
      });
      listToolStatesByOperationId.mockResolvedValue([
        drawn({ component: 'Stat', label: 'Failure rate', value: '4.2%' }),
      ]);
    });

    it('puts the named card on the brief', async () => {
      const result = await createBrief({ surfaceId: 'rate' });

      expect(result.success).toBe(true);
      expect(create.mock.calls[0][0].metadata).toEqual({
        surface: expect.objectContaining({ surfaceId: 'rate' }),
      });
    });

    it('creates nothing and says why when the card was never drawn or has a form', async () => {
      const missing = await createBrief({ surfaceId: 'other' });
      expect(missing).toMatchObject({ success: false });
      expect(missing.content).toContain('No card "other" was drawn');

      listToolStatesByOperationId.mockResolvedValue([
        drawn({ component: 'TextField', label: 'Reason', value: '' }),
      ]);
      const form = await createBrief({ surfaceId: 'rate' });
      expect(form.content).toContain('remove TextField (root)');
      expect(create).not.toHaveBeenCalled();
    });

    it('marks a report with nothing new as info, without a card', async () => {
      await createBrief({ noChange: true, priority: 'normal', surfaceId: 'rate' });

      expect(create.mock.calls[0][0]).toMatchObject({
        metadata: { noChange: true },
        priority: 'info',
      });
    });

    it('ignores noChange on a decision', async () => {
      await createBrief({ noChange: true, priority: 'urgent', type: 'decision' });

      expect(create.mock.calls[0][0].priority).toBe('urgent');
      expect(create.mock.calls[0][0]).not.toHaveProperty('metadata');
    });
  });
});
