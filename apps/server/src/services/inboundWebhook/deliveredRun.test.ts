// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { agentInboxReport } from '@/server/router-hono/agent/handlers/agentInboxReport';
import { inboundWebhookReport } from '@/server/router-hono/agent/handlers/inboundWebhookReport';
import { postTaskRunToChannel } from '@/server/services/task/channelDelivery';

/** Every way a finished run's answer reaches a Channel leaves the run's own topic read. */

const mocks = vi.hoisted(() => ({
  clearRunUnread: vi.fn(),
  ownerReport: vi.fn(),
  postAnswer: vi.fn(),
  webhookReport: vi.fn(),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: { clearRunUnread: mocks.clearRunUnread },
}));
vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn(function () {
    return { updateContext: vi.fn() };
  }),
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/business/server/channel/ownerReport', () => ({
  reportRunToOwnerChannel: mocks.ownerReport,
}));
vi.mock('@/business/server/channel/runDelivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postRunAnswerToChannel: mocks.postAnswer,
  reportWebhookRunToChannel: mocks.webhookReport,
}));

const id = '7b0a3c52-6f0e-4b58-9d0e-0f3f5a1f2c11';
const context = (body: object) =>
  ({
    json: (data: unknown, status = 200) => Response.json(data, { status }),
    req: { json: async () => body },
  }) as any;

const deliveries = {
  mail: async (result: string) => {
    mocks.ownerReport.mockResolvedValue(result);
    return agentInboxReport(context({ accountId: id, operationId: 'op-1' }));
  },
  task: async (result: string) => {
    mocks.postAnswer.mockResolvedValue({ result });
    return postTaskRunToChannel({} as LobeChatDatabase, {
      operationId: 'op-1',
      scope: { userId: 'user-1' },
      task: { config: { delivery: { channelId: 'chn_1' } }, id: 'task-1', identifier: 'T-1' },
    });
  },
  webhook: async (result: string) => {
    mocks.webhookReport.mockResolvedValue(result);
    return inboundWebhookReport(context({ operationId: 'op-1', webhookId: id }));
  },
};

beforeEach(() => {
  mocks.clearRunUnread.mockReset();
});

describe.each(Object.entries(deliveries))('unread mark of a delivered %s run', (_, deliver) => {
  it.each(['posted', 'silent'])('is taken back when the result is %s', async (result) => {
    await deliver(result);

    expect(mocks.clearRunUnread).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'op-1');
  });

  it.each(['unavailable', 'not-done'])('stays when the result is %s', async (result) => {
    await deliver(result);

    expect(mocks.clearRunUnread).not.toHaveBeenCalled();
  });
});

it('still reports a delivered run when clearing the mark fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.clearRunUnread.mockRejectedValue(new Error('db down'));

  await expect(deliveries.task('posted')).resolves.toBe('posted');
  expect((await deliveries.webhook('posted')).status).toBe(200);
});
