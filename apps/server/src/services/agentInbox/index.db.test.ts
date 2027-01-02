// @vitest-environment node
import { agentOperations, agents, topics, users } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentInboxOpenRun, AgentInboxSource } from '.';
import { AgentInboxError, AgentInboxService, createAgentInboxKey } from '.';

const mocks = vi.hoisted(() => ({
  callerContexts: [] as unknown[],
  createWithPlaintext: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@/server/routers/lambda/agentNotify', () => ({
  createAgentNotifyRouter: () => ({
    createCaller: (ctx: unknown) => {
      mocks.callerContexts.push(ctx);
      return { notify: mocks.notify };
    },
  }),
}));

vi.mock('@/database/models/apiKey', () => ({
  ApiKeyModel: class {
    createWithPlaintext = mocks.createWithPlaintext;
  },
}));

const meter = vi.hoisted(() => ({
  finishAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  signalAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  startAgentRunMeter: vi.fn(async (_params: unknown) => {}),
}));
vi.mock('@/business/server/agent-run/runMeter', () => meter);

const db = await getTestDB();
const ownerId = 'inbox-owner';
const requesterId = 'inbox-requester';
const agentId = 'agt_dot';
const hosted = {
  heterogeneousProvider: { delivery: 'inbox', externalAgentId: 'dot', type: 'external' },
};

const seedRun = async (
  id: string,
  {
    agent = agentId,
    createdAt = new Date(),
    inbox = true,
    status = 'running',
  }: { agent?: string; createdAt?: Date; inbox?: boolean; status?: string } = {},
) =>
  db.insert(agentOperations).values({
    agentId: agent,
    createdAt,
    id,
    metadata: inbox
      ? {
          externalInbox: {
            channel: true,
            prompt: `prompt of ${id}`,
            queuedAt: createdAt.toISOString(),
            state: 'pending',
          },
        }
      : {},
    status: status as never,
    topicId: 'tpc_dot',
    // A run executes as the person it answers, who need not be the agent's owner.
    userId: requesterId,
  });

const inbox = () => new AgentInboxService(db, ownerId, undefined, agentId);

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.callerContexts.length = 0;
  await db.delete(agentOperations);
  await db.delete(topics);
  await db.delete(agents);
  await db.delete(users);
  await db.insert(users).values([{ id: ownerId }, { id: requesterId }]);
  await db.insert(agents).values([
    { agencyConfig: hosted as never, id: agentId, title: 'Dot', userId: ownerId },
    {
      agencyConfig: { heterogeneousProvider: { externalAgentId: 'x', type: 'external' } } as never,
      id: 'agt_device',
      title: 'On a device',
      userId: ownerId,
    },
  ]);
  await db.insert(topics).values({ agentId, id: 'tpc_dot', userId: requesterId } as never);
});

describe('AgentInboxService.listRuns', () => {
  it('lists the open runs of its own agent, oldest first, and marks them taken', async () => {
    await seedRun('op_new', { createdAt: new Date('2026-12-05T10:00:00Z') });
    await seedRun('op_old', { createdAt: new Date('2026-12-05T09:00:00Z') });
    await seedRun('op_done', { status: 'done' });
    await seedRun('op_native', { inbox: false });
    await seedRun('op_other', { agent: 'agt_device' });

    const runs = await inbox().listRuns();

    expect(runs.map((run) => [run.id, run.prompt, run.state])).toEqual([
      ['op_old', 'prompt of op_old', 'pending'],
      ['op_new', 'prompt of op_new', 'pending'],
    ]);
    const [row] = await db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op_old'));
    expect(row.metadata).toMatchObject({
      externalInbox: { prompt: 'prompt of op_old', state: 'taken', takenAt: expect.any(String) },
    });
    expect((await inbox().listRuns()).map((run) => run.state)).toEqual(['taken', 'taken']);
    // Their time counts from here, once, for the person each run answers.
    expect(meter.signalAgentRunMeter.mock.calls.map(([params]) => params)).toEqual(
      expect.arrayContaining(
        ['op_old', 'op_new'].map((operationId) => ({
          operationId,
          state: 'working',
          userId: requesterId,
        })),
      ),
    );
    expect(meter.signalAgentRunMeter).toHaveBeenCalledTimes(2);
  });

  it('stops speaking for an agent that is no longer a hosted agent of the key owner', async () => {
    await expect(
      new AgentInboxService(db, ownerId, undefined, 'agt_device').listRuns(),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      new AgentInboxService(db, requesterId, undefined, agentId).listRuns(),
    ).rejects.toBeInstanceOf(AgentInboxError);
    await expect(
      new AgentInboxService(db, ownerId, 'ws-other', agentId).listRuns(),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('AgentInboxService.peekRuns', () => {
  it('shows the owner what is waiting, with its topic, without taking anything', async () => {
    await seedRun('op_old', { createdAt: new Date('2026-12-05T09:00:00Z') });

    const runs = await inbox().peekRuns();

    expect(runs).toEqual([
      expect.objectContaining({
        id: 'op_old',
        prompt: 'prompt of op_old',
        state: 'pending',
        topicId: 'tpc_dot',
      }),
    ]);
    const [row] = await db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op_old'));
    expect(row.metadata).toMatchObject({ externalInbox: { state: 'pending' } });
  });

  it('shows nothing to anyone but the hosted agent’s owner', async () => {
    await expect(
      new AgentInboxService(db, requesterId, undefined, agentId).peekRuns(),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('AgentInboxService.reply', () => {
  it('posts the reply as the run itself, then settles it', async () => {
    await seedRun('op_1');
    mocks.notify.mockResolvedValueOnce({ messageId: 'msg_1' }).mockResolvedValueOnce({});

    await expect(inbox().reply('op_1', { content: 'Hi from Dot' })).resolves.toEqual({
      messageId: 'msg_1',
    });

    // Bound to the one operation, as the person it runs for, like a device run's own token.
    expect(mocks.callerContexts[0]).toMatchObject({
      heteroOperationCapabilities: ['agent:notify'],
      heteroOperationScope: 'op_1',
      userId: requesterId,
    });
    const target = { agentId, operationId: 'op_1', role: 'assistant', topicId: 'tpc_dot' };
    expect(mocks.notify).toHaveBeenNthCalledWith(1, { ...target, content: 'Hi from Dot' });
    expect(mocks.notify).toHaveBeenNthCalledWith(2, { ...target, content: '', done: true });
  });

  it('fails the run with the reason it was given', async () => {
    await seedRun('op_1');
    mocks.notify.mockResolvedValue({});

    await inbox().reply('op_1', { error: { message: 'Cannot reach my tools' } });

    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ done: true, error: { message: 'Cannot reach my tools' } }),
    );
  });

  it('refuses runs that are not open runs of its agent', async () => {
    await seedRun('op_done', { status: 'done' });
    await seedRun('op_other', { agent: 'agt_device' });
    await seedRun('op_native', { inbox: false });

    await expect(inbox().reply('op_done', { content: 'late' })).rejects.toMatchObject({
      status: 409,
    });
    await expect(inbox().reply('op_other', { content: 'x' })).rejects.toMatchObject({
      status: 404,
    });
    await expect(inbox().reply('op_native', { content: 'x' })).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});

describe('AgentInboxService.typing', () => {
  it('takes the run and refreshes its lease while the agent works on it', async () => {
    await seedRun('op_1', { createdAt: new Date('2026-12-05T09:00:00Z') });
    await db
      .update(agentOperations)
      .set({ updatedAt: new Date('2026-12-05T09:00:00Z') })
      .where(eq(agentOperations.id, 'op_1'));

    const { expiresAt } = await inbox().typing('op_1');
    expect(meter.signalAgentRunMeter).toHaveBeenCalledWith({
      operationId: 'op_1',
      state: 'working',
      userId: requesterId,
    });

    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const [row] = await db
      .select({ metadata: agentOperations.metadata, updatedAt: agentOperations.updatedAt })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op_1'));
    expect(row.metadata).toMatchObject({ externalInbox: { state: 'taken' } });
    expect(row.updatedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('refuses runs that are not open runs of its agent', async () => {
    await seedRun('op_done', { status: 'done' });

    await expect(inbox().typing('op_done')).rejects.toMatchObject({ status: 409 });
    await expect(inbox().typing('op_missing')).rejects.toMatchObject({ status: 404 });
  });
});

describe('AgentInboxService.decline', () => {
  it('ends the run with no reply and no error', async () => {
    await seedRun('op_1');
    mocks.notify.mockResolvedValue({});

    await inbox().decline('op_1', { reason: 'not for me' });

    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith({
      agentId,
      content: '',
      done: true,
      operationId: 'op_1',
      role: 'assistant',
      topicId: 'tpc_dot',
    });
  });
});

describe('AgentInboxService with another source of runs', () => {
  const sourceRun = (id: string, queuedAt: string): AgentInboxOpenRun => ({
    channel: true,
    id,
    prompt: `prompt of ${id}`,
    queuedAt,
    state: 'pending',
    topicId: null,
  });
  const createSource = () =>
    ({
      decline: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([sourceRun('src_mid', '2026-12-05T09:30:00.000Z')]),
      owns: (runId: string) => runId.startsWith('src_'),
      peek: vi.fn().mockResolvedValue([sourceRun('src_mid', '2026-12-05T09:30:00.000Z')]),
      reply: vi.fn().mockResolvedValue({ messageId: 'msg_src' }),
      typing: vi.fn().mockResolvedValue({ expiresAt: '2026-12-05T10:01:00.000Z' }),
    }) satisfies AgentInboxSource;
  const withSource = (source: AgentInboxSource, userId = ownerId) =>
    new AgentInboxService(db, userId, undefined, agentId, [source]);

  it('lists both kinds of run together, oldest first', async () => {
    await seedRun('op_new', { createdAt: new Date('2026-12-05T10:00:00Z') });
    await seedRun('op_old', { createdAt: new Date('2026-12-05T09:00:00Z') });
    const source = createSource();

    const runs = await withSource(source).listRuns();

    expect(runs.map((run) => run.id)).toEqual(['op_old', 'src_mid', 'op_new']);
    expect(runs[1]).toEqual({
      id: 'src_mid',
      prompt: 'prompt of src_mid',
      queuedAt: '2026-12-05T09:30:00.000Z',
      state: 'pending',
    });
    expect(source.list).toHaveBeenCalledWith({
      agentId,
      db,
      userId: ownerId,
      workspaceId: undefined,
    });
    expect(source.peek).not.toHaveBeenCalled();
  });

  it('shows the owner both kinds through the source’s side-effect-free view', async () => {
    await seedRun('op_old', { createdAt: new Date('2026-12-05T09:00:00Z') });
    const source = createSource();

    const runs = await withSource(source).peekRuns();

    expect(runs.map((run) => [run.id, run.channel])).toEqual([
      ['op_old', true],
      ['src_mid', true],
    ]);
    expect(source.list).not.toHaveBeenCalled();
  });

  it('hands a run the source owns to that source, and no other', async () => {
    const source = createSource();
    const service = withSource(source);

    await expect(service.reply('src_1', { content: 'Hi' })).resolves.toEqual({
      messageId: 'msg_src',
    });
    await expect(service.typing('src_1')).resolves.toEqual({
      expiresAt: '2026-12-05T10:01:00.000Z',
    });
    await service.decline('src_1', { reason: 'busy' });

    const ctx = { agentId, db, userId: ownerId, workspaceId: undefined };
    expect(source.reply).toHaveBeenCalledWith(ctx, 'src_1', { content: 'Hi' });
    expect(source.typing).toHaveBeenCalledWith(ctx, 'src_1');
    expect(source.decline).toHaveBeenCalledWith(ctx, 'src_1', { reason: 'busy' });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('checks the key before any source is asked', async () => {
    const source = createSource();
    const service = withSource(source, requesterId);

    await expect(service.listRuns()).rejects.toMatchObject({ status: 403 });
    await expect(service.reply('src_1', { content: 'Hi' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.typing('src_1')).rejects.toMatchObject({ status: 403 });
    await expect(service.decline('src_1')).rejects.toMatchObject({ status: 403 });
    expect(source.list).not.toHaveBeenCalled();
    expect(source.reply).not.toHaveBeenCalled();
    expect(source.typing).not.toHaveBeenCalled();
    expect(source.decline).not.toHaveBeenCalled();
  });
});

describe('createAgentInboxKey', () => {
  it('mints a key scoped to the hosted agent alone', async () => {
    mocks.createWithPlaintext.mockResolvedValue({
      expiresAt: new Date('2027-01-04'),
      id: 'key_1',
      key: 'sk-lh-plain',
      name: 'Dot inbox',
    });

    const result = await createAgentInboxKey(db, { agentId, expiresInDays: 30, userId: ownerId });

    expect(mocks.createWithPlaintext).toHaveBeenCalledWith({
      expiresAt: expect.any(Date),
      name: 'Dot inbox',
      scopes: ['agent-inbox:agt_dot'],
    });
    expect(result).toEqual({
      expiresAt: new Date('2027-01-04'),
      id: 'key_1',
      key: 'sk-lh-plain',
      name: 'Dot inbox',
    });
  });

  it('refuses agents the caller does not own, or that have no inbox', async () => {
    await expect(createAgentInboxKey(db, { agentId, userId: requesterId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      createAgentInboxKey(db, { agentId: 'agt_device', userId: ownerId }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(mocks.createWithPlaintext).not.toHaveBeenCalled();
  });
});
