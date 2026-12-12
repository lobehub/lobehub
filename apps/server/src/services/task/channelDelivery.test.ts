// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

import {
  checkTaskDeliveryConfig,
  normalizeTaskDeliveryConfig,
  postTaskRunToChannel,
  queueTaskDelivery,
  resolveTaskDeliveryInput,
  taskChannelDeliveryRun,
} from './channelDelivery';

/**
 * Without collaboration channels (the slot defaults), a task cannot be set to post its results to
 * a Channel, and a delivery stored earlier only records why its posts stopped.
 */

const updateContext = vi.hoisted(() => vi.fn());
vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn(function () {
    return { updateContext };
  }),
}));

const db = {} as LobeChatDatabase;
const scope = { userId: 'user-1' };

beforeEach(() => {
  updateContext.mockReset();
});

describe('task Channel delivery without channels', () => {
  it('refuses a delivery target', async () => {
    await expect(
      normalizeTaskDeliveryConfig(db, scope, 'agt-1', { delivery: { channelId: 'chn_1' } }),
    ).rejects.toBeInstanceOf(ChannelDeliveryError);
  });

  it('turns the refusal into a bad request for an API write', async () => {
    const error = await checkTaskDeliveryConfig(db, scope, 'agt-1', {
      delivery: { channelId: 'chn_1' },
    }).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe('BAD_REQUEST');
  });

  it('still lets a write clear the delivery or leave it out', async () => {
    await expect(
      normalizeTaskDeliveryConfig(db, scope, 'agt-1', { delivery: null }),
    ).resolves.toEqual({ delivery: null });
    await expect(normalizeTaskDeliveryConfig(db, scope, 'agt-1', { model: 'm' })).resolves.toEqual({
      model: 'm',
    });
  });

  it('finds no conversation for `{}`', async () => {
    await expect(resolveTaskDeliveryInput(db, 'op-1', {})).rejects.toBeInstanceOf(
      ChannelDeliveryError,
    );
  });

  it('returns why a schedule write was refused and queues nothing', async () => {
    const ops: Promise<unknown>[] = [];
    const changes: string[] = [];
    const updateConfig = vi.fn();

    const refused = await queueTaskDelivery(
      { db, taskCaller: { updateConfig }, userId: 'user-1' },
      { assigneeAgentId: 'agt-1', id: 'task-1' },
      { channelId: 'chn_1' },
      ops,
      changes,
    );

    expect(refused).toMatch(/not available/);
    expect(ops).toHaveLength(0);
    expect(updateConfig).not.toHaveBeenCalled();
  });

  it('tells a run of a stored delivery nothing extra', () => {
    expect(taskChannelDeliveryRun({ delivery: { channelId: 'chn_1' } })?.instructions).toBe('');
  });

  it('records on the task that a stored delivery cannot post', async () => {
    const result = await postTaskRunToChannel(db, {
      operationId: 'op-1',
      scope,
      task: { config: { delivery: { channelId: 'chn_1' } }, id: 'task-1', identifier: 'T-1' },
    });

    expect(result).toBe('unavailable');
    expect(updateContext).toHaveBeenCalledWith('task-1', {
      delivery: { lastError: expect.objectContaining({ code: 'channel_unavailable' }) },
    });
  });

  it('does nothing for a task without a delivery', async () => {
    await expect(
      postTaskRunToChannel(db, {
        operationId: 'op-1',
        scope,
        task: { config: {}, id: 'task-1', identifier: 'T-1' },
      }),
    ).resolves.toBe('none');
    expect(updateContext).not.toHaveBeenCalled();
  });
});
