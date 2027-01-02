// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { SourceCheck_By } from '@lobechat/proto/agent-runtime/input';
import { StartRequestSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages } from '@/database/schemas';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { withSwitchHint } from '../admissionError';
import { clean, cleanOnceBeforeCases, deployment, ids, seed } from '../host/host.testHelper';
import { toolCatalog } from '../toolCatalog';
import { collectContext } from './collect';
import { giveUpAfterMs, launch, restart, restartAfterMs } from './launch';

const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
const mocks = vi.hoisted(() => ({
  buildRunState: vi.fn(),
  buildStartRequest: vi.fn(),
  getView: vi.fn(),
  mayViewAnswers: vi.fn(),
  report: vi.fn(async (_event: unknown) => {}),
  start: vi.fn(),
}));
vi.mock('../turn/client', () => ({
  turnClient: () => ({ getView: mocks.getView, start: mocks.start }),
}));
vi.mock('../turn/services', () => ({ turnServices: () => ({ report: mocks.report }) }));
vi.mock('./collect', () => ({ buildRunState: mocks.buildRunState, collectContext: vi.fn() }));
vi.mock('./request', () => ({ buildStartRequest: mocks.buildStartRequest }));
vi.mock('./viewable', () => ({ mayViewAnswers: mocks.mayViewAnswers }));
vi.mock('./ask', () => ({
  openAsk: vi.fn(),
  restoreSource: async () => ({ deps: {}, params: {} }),
}));

const db = await getTestDB();
const row = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0]!;
const source = { deps: { db }, params: {} } as never;
const fails = (code: Code) => () => Promise.reject(new ConnectError('secret text', code));

const accept = async (ageMs = 0, turn: object = {}) => {
  await seed(db, {
    operation: {
      createdAt: new Date(Date.now() - ageMs),
      id: turnId,
      metadata: {
        _hooks: [{ id: 'hook', type: 'afterStep' }],
        turn: {
          ask: 'sealed',
          deploymentId: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
          generation: 1,
          ...turn,
        },
        timeLimit: { deadline: '2027-01-01T00:00:00.000Z', timeoutMs: 1 },
      } as never,
    },
  });
  return row();
};

cleanOnceBeforeCases(db);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.buildRunState.mockResolvedValue({});
  mocks.buildStartRequest.mockImplementation(async () =>
    create(StartRequestSchema, { toolset: { catalogHash: 'hash' }, turnId }),
  );
  mocks.getView.mockResolvedValue({ found: false });
  mocks.start.mockResolvedValue({ needCatalog: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
afterAll(() => clean(db));

/** Lets the pauses between two attempts pass at once. */
async function hurry<T>(work: Promise<T>) {
  let settled = false;
  const done = work.finally(() => {
    settled = true;
  });
  done.catch(() => {});
  while (!settled) {
    await vi.advanceTimersByTimeAsync(10_000);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  return done;
}

describe('launch', () => {
  it('sends the limits and the place the operation has', async () => {
    const operation = await accept(0, { branchId: 'branch', stopAtMs: 42 });
    await launch(db, deployment, operation, source);
    expect(mocks.buildStartRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        hookTypes: ['afterStep'],
        limits: { deadlineMs: Date.parse('2027-01-01T00:00:00.000Z'), stopMs: 42 },
        place: expect.objectContaining({ branchId: 'branch', generation: 1 }),
      }),
    );
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(await row()).toMatchObject({ status: 'running' });
  });

  it.each([
    ['nobody left it to the engine', undefined, true, true],
    ['the engine is to build it', 'engine', true, false],
    ['the user may not see all answers, which the engine does not check', 'engine', false, true],
  ])('assembles the first model request or not: %s', async (_, firstRequestBy, sees, assemble) => {
    mocks.mayViewAnswers.mockResolvedValue(sees);
    await launch(db, deployment, await accept(0, { firstRequestBy }), source);
    expect(mocks.mayViewAnswers).toHaveBeenCalledTimes(firstRequestBy ? 1 : 0);
    expect(vi.mocked(collectContext).mock.calls.map(([, , , options]) => options)).toEqual([
      { assemble },
    ]);
  });

  it.each([true, false])('logs who builds the first model request (%s)', async (fresh) => {
    const log = vi.spyOn(turnLog, 'info');
    mocks.buildStartRequest.mockResolvedValue(
      create(StartRequestSchema, { context: { fresh }, toolset: {}, turnId }),
    );
    await launch(db, deployment, await accept(), source);
    expect(log).toHaveBeenCalledWith(
      'A turn was handed over',
      expect.objectContaining({
        bytes: expect.any(Number),
        collectMs: expect.any(Number),
        firstRequestBy: fresh ? 'engine' : 'host',
        handOverMs: expect.any(Number),
        parts: expect.anything(),
      }),
    );
  });

  describe('who judges what the turn may still read', () => {
    const handed = async (turn: object, fields: object = {}, state: object = {}) => {
      mocks.buildRunState.mockResolvedValue(state);
      const operation = await accept(0, turn);
      await launch(db, deployment, { ...operation, ...fields }, source);
      return mocks.buildStartRequest.mock.calls[0][0].sourceCheck;
    };

    it('is this server alone unless the turn says otherwise', async () => {
      expect(await handed({})).toBeUndefined();
    });

    it.each([
      ['compared', SourceCheck_By.HOST_COMPARED],
      ['engine', SourceCheck_By.ENGINE],
    ])('is %s', async (sourceCheckBy, by) => {
      expect(await handed({ sourceCheckBy })).toEqual({ agentId: ids.agent, by });
    });

    it('names the agent that a builder edits', async () => {
      const appContext = { editingAgentId: 'agt_edited', scope: 'agent_builder' };
      expect(await handed({ sourceCheckBy: 'engine' }, { appContext })).toMatchObject({
        agentId: 'agt_edited',
      });
    });

    it('is the engine for the visitor of a shared agent as well', async () => {
      const principal = { actor: { shareVisitor: { shareId: 'share' } } };
      expect(await handed({ sourceCheckBy: 'engine' }, {}, { principal })).toEqual({
        agentId: ids.agent,
        by: SourceCheck_By.ENGINE,
      });
    });

    it('is the engine for a conversation without an agent as well', async () => {
      expect(await handed({ sourceCheckBy: 'engine' }, { agentId: null })).toEqual({
        agentId: '',
        by: SourceCheck_By.ENGINE,
      });
    });

    it.each([
      [undefined, 'host'],
      [SourceCheck_By.HOST_COMPARED, 'compared'],
      [SourceCheck_By.ENGINE, 'engine'],
    ])('is logged (%s)', async (by, sourceCheckBy) => {
      const log = vi.spyOn(turnLog, 'info');
      mocks.buildStartRequest.mockResolvedValue(
        create(StartRequestSchema, { context: { sourceCheck: { by } }, toolset: {}, turnId }),
      );
      await launch(db, deployment, await accept(), source);
      expect(log).toHaveBeenCalledWith(
        'A turn was handed over',
        expect.objectContaining({ sourceCheckBy }),
      );
    });
  });

  it('repeats the same request until the engine answers', async () => {
    mocks.start
      .mockImplementationOnce(fails(Code.Unavailable))
      .mockImplementationOnce(fails(Code.DeadlineExceeded))
      .mockImplementationOnce(fails(Code.ResourceExhausted));
    await hurry(launch(db, deployment, await accept(), source));
    expect(mocks.start).toHaveBeenCalledTimes(4);
    expect(new Set(mocks.start.mock.calls.map(([request]) => request)).size).toBe(1);
    expect(mocks.buildStartRequest).toHaveBeenCalledTimes(1);
    expect((await row()).status).toBe('running');
  });

  it('leaves the turn to a later restart when the engine stays away', async () => {
    mocks.start.mockImplementation(fails(Code.Unavailable));
    await hurry(launch(db, deployment, await accept(), source));
    expect(mocks.start).toHaveBeenCalledTimes(6);
    expect((await row()).status).toBe('running');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('secret text');
  });

  it('sends the catalog only when the engine lacks it', async () => {
    const sent: string[] = [];
    mocks.start.mockImplementation(async ({ toolset }) => {
      sent.push(toolset.catalogJson);
      return { needCatalog: !toolset.catalogJson };
    });
    await launch(db, deployment, await accept(), source);
    expect(sent).toEqual(['', toolCatalog().json]);
    expect((await row()).status).toBe('running');
  });

  it.each([Code.FailedPrecondition, Code.InvalidArgument])(
    'ends a refused turn and keeps its messages (%s)',
    async (code) => {
      mocks.start.mockImplementation(fails(code));
      await launch(db, deployment, await accept(), source);
      expect(mocks.start).toHaveBeenCalledTimes(1);
      expect(await row()).toMatchObject({
        completionReason: 'error',
        error: { type: 'ServerAgentRuntimeError' },
        status: 'error',
      });
      expect(JSON.stringify(await row())).not.toContain('secret text');
      expect(await db.select().from(messages).where(eq(messages.id, ids.assistant))).toHaveLength(
        1,
      );
      expect(mocks.report).toHaveBeenCalledTimes(1);
    },
  );

  it('ends a turn too large for the engine without sending it', async () => {
    mocks.buildStartRequest.mockResolvedValue(
      create(StartRequestSchema, {
        context: { materialsJson: 'x'.repeat(128 * 1024 * 1024) },
        turnId,
      }),
    );
    await launch(db, deployment, await accept(), source);
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await row()).status).toBe('error');
  });

  it('ends a turn that the tool catalog makes too large', async () => {
    const limit = 128 * 1024 * 1024;
    mocks.buildStartRequest.mockResolvedValue(
      create(StartRequestSchema, {
        context: { materialsJson: 'x'.repeat(limit - 4096) },
        toolset: { catalogHash: 'hash' },
        turnId,
      }),
    );
    expect(toolCatalog().json.length).toBeGreaterThan(4096);
    mocks.start.mockResolvedValue({ needCatalog: true });
    await hurry(launch(db, deployment, await accept(), source));
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(await row()).toMatchObject({
      error: { message: 'The conversation is too large to be sent to the model.' },
      status: 'error',
    });
  });

  it('ends a turn whose context cannot be collected', async () => {
    mocks.buildRunState.mockRejectedValue(new Error('No agent'));
    await launch(db, deployment, await accept(), source);
    expect(await row()).toMatchObject({ error: { message: 'No agent' }, status: 'error' });
  });

  it('tells a user nothing about where the engine is', async () => {
    const error = new ConnectError('connect ECONNREFUSED 10.0.0.7:8080', Code.Unavailable);
    mocks.buildRunState.mockRejectedValue(error);
    await launch(db, deployment, await accept(), source);
    const ended = await row();
    expect(ended).toMatchObject({
      error: { message: withSwitchHint('The execution service is temporarily unavailable.') },
      status: 'error',
    });
    expect(JSON.stringify(ended)).not.toContain('10.0.0.7');
    // The log names what kind of failure it was, and leaves out the address, too.
    const logged = vi.mocked(console.error).mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('"code":"Unavailable"');
    expect(logged).toContain(turnId);
    expect(logged).not.toContain('10.0.0.7');
  });

  it('sends nothing for a turn stopped while its context was collected', async () => {
    const operation = await accept();
    mocks.buildRunState.mockImplementation(async () => {
      await db
        .update(agentOperations)
        .set({ status: 'interrupted' })
        .where(eq(agentOperations.id, turnId));
      return {};
    });
    await launch(db, deployment, operation, source);
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await row()).status).toBe('interrupted');
  });
});

describe('restart', () => {
  it('sends a turn the engine does not know', async () => {
    await accept(restartAfterMs + 1000);
    await restart(db, turnId, deployment);
    expect(mocks.getView).toHaveBeenCalledWith({ turnId, visibility: 'owner' });
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is still on its way', restartAfterMs - 5000, {}],
    ['runs already', giveUpAfterMs, { epoch: 1 }],
    ['belongs to another deployment', giveUpAfterMs, { deploymentId: 'other' }],
  ])('leaves a turn alone that %s', async (_, age, turn) => {
    await accept(age, turn);
    await restart(db, turnId, deployment);
    expect(mocks.getView).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await row()).status).toBe('running');
  });

  it('collects nothing when the engine has the turn', async () => {
    mocks.getView.mockResolvedValue({ found: true });
    await accept(giveUpAfterMs + 1000);
    await restart(db, turnId, deployment);
    expect(mocks.buildRunState).not.toHaveBeenCalled();
    expect((await row()).status).toBe('running');
  });

  it('decides nothing while the engine cannot say what it has', async () => {
    mocks.getView.mockImplementation(fails(Code.Unavailable));
    await accept(giveUpAfterMs + 1000);
    await expect(restart(db, turnId, deployment)).rejects.toThrow();
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await row()).status).toBe('running');
  });

  it('gives up collecting only after fifteen minutes', async () => {
    mocks.buildRunState.mockRejectedValue(new Error('No agent'));
    await accept(giveUpAfterMs - 5000);
    await restart(db, turnId, deployment);
    expect((await row()).status).toBe('running');

    await accept(giveUpAfterMs + 1000);
    // Another server got through while this one collected.
    mocks.getView.mockResolvedValueOnce({ found: false }).mockResolvedValueOnce({ found: true });
    await restart(db, turnId, deployment);
    expect((await row()).status).toBe('running');
    // The engine cannot be asked again.
    mocks.getView
      .mockResolvedValueOnce({ found: false })
      .mockImplementationOnce(fails(Code.Unavailable));
    await expect(restart(db, turnId, deployment)).rejects.toThrow();
    expect((await row()).status).toBe('running');

    await restart(db, turnId, deployment);
    expect(await row()).toMatchObject({ error: { message: 'No agent' }, status: 'error' });
  });

  it('ends a refused turn', async () => {
    mocks.start.mockImplementation(fails(Code.FailedPrecondition));
    await accept(restartAfterMs + 1000);
    await restart(db, turnId, deployment);
    expect(await row()).toMatchObject({
      error: { message: withSwitchHint('The execution service cannot run this turn.') },
      status: 'error',
    });
  });
});
