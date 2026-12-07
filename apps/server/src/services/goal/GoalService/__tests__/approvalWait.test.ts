// @vitest-environment node
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { messagePlugins, messages, taskTopics, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { TaskRunnerService } from '../../../taskRunner';
import { awaitingApprovals } from '../../manager/planningInputs';
import { registerGoalServiceTestCleanup } from '../../testUtils';
import { GoalService } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'goal-service-test-user';

registerGoalServiceTestCleanup(serverDB, userId);

describe('GoalService.graph approvalWaits', () => {
  it('flags an active task whose running run holds an unanswered approval, and clears it once answered', async () => {
    vi.spyOn(TaskRunnerService.prototype, 'runTask').mockResolvedValue({
      operationId: 'op-approval',
      success: true,
    } as never);
    const service = new GoalService(serverDB, userId);
    const created = await service.create({ title: 'Parked on approval', tasks: ['Delete frames'] });
    const moved = await service.tick(created.goal.id);

    const topicId = 'tpc_approval_wait';
    await serverDB.insert(topics).values({ id: topicId, userId });
    await serverDB.insert(taskTopics).values({
      operationId: 'op-approval',
      seq: 1,
      status: 'running',
      taskId: moved.taskId!,
      topicId,
      userId,
    });
    await serverDB.insert(messages).values({
      content: '',
      id: 'msg_approval_wait',
      role: 'tool',
      topicId,
      userId,
    });
    await serverDB.insert(messagePlugins).values({
      apiName: 'Bash',
      id: 'msg_approval_wait',
      identifier: 'claude-code',
      intervention: { status: 'pending' },
      toolCallId: 'tc-approval-wait',
      userId,
    });

    const waiting = await service.graph(created.goal.id);
    const node = waiting.nodes.find((n) => n.taskId === moved.taskId)!;
    expect(waiting.approvalWaits).toEqual({
      [node.id]: expect.objectContaining({
        label: 'claude-code · Bash',
        messageId: 'msg_approval_wait',
        topicId,
      }),
    });

    const fresh = await awaitingApprovals({ db: serverDB, userId }, waiting, serverDB);
    expect(fresh).toEqual([
      expect.objectContaining({
        taskId: moved.taskId,
        tool: 'claude-code · Bash',
        since: expect.any(String),
      }),
    ]);
    expect(fresh[0]).not.toHaveProperty('overdue');
    const late = await awaitingApprovals(
      { db: serverDB, userId },
      waiting,
      serverDB,
      Date.now() + 31 * 60_000,
    );
    expect(late[0]).toMatchObject({ overdue: true });

    await serverDB
      .update(messagePlugins)
      .set({ intervention: { status: 'approved' } })
      .where(eq(messagePlugins.id, 'msg_approval_wait'));

    expect((await service.graph(created.goal.id)).approvalWaits).toBeUndefined();
  });
});
