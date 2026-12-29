// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { agentOperations, messagePlugins } from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment, ids, seed } from '../host/host.testHelper';
import { tellEnd, untoldEnds } from './untoldEnds';

const report = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('../host/service', async (original) => ({
  ...(await original<object>()),
  reportExternalChildOf: report,
}));

vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
}));

const db = await getTestDB();
const minute = 60_000;
const deploymentId = deployment.AGENT_RUNTIME_DEPLOYMENT_ID;
const child = 'op_1798459200000_agt_a_tpc_a_external';
const turn = 'op_1798459200000_agt_a_tpc_a_go_0123456789abcdef';
const threadId = 'thread_external';

const subAgent = {
  body: {
    parentDispatchId: 'dispatch',
    parentOperationId: turn,
    threadId,
    toolMessageId: ids.tool,
  },
  id: 'sub-agent-bridge',
};
const member = {
  body: {
    anchorMessageId: ids.tool,
    expectedMembers: 1,
    groupToolMessageId: ids.tool,
    mode: 'in_group',
    onComplete: 'resume',
    parentDispatchId: 'dispatch',
    parentOperationId: turn,
  },
  id: 'group-member-bridge',
};

type Row = Partial<typeof agentOperations.$inferInsert>;
const end = (
  minutesAgo: number,
  values: Row = {},
  hook: typeof member | typeof subAgent = subAgent,
) =>
  db.insert(agentOperations).values({
    completedAt: new Date(Date.now() - minutesAgo * minute),
    completionReason: 'done',
    id: child,
    metadata: {
      _hooks: [
        { id: 'thread-completion', type: 'onComplete' },
        { id: hook.id, type: 'onComplete', webhook: { body: hook.body, url: '/' } },
      ],
    } as never,
    parentOperationId: turn,
    status: 'done',
    userId: ids.user,
    ...values,
  });
const setRow = (state: object) =>
  db.update(messagePlugins).set({ state }).where(eq(messagePlugins.id, ids.tool));
const setParent = (values: Row) =>
  db.update(agentOperations).set(values).where(eq(agentOperations.id, turn));

beforeEach(async () => {
  report.mockClear();
  await seed(db, {
    operation: {
      id: turn,
      metadata: { turn: { deploymentId, epoch: 1 } } as never,
      status: 'waiting_for_async_tool',
    },
  });
  await setRow({ status: 'pending' });
});
afterAll(() => clean(db));

it('tells a waiting turn again how its external sub-agent ended', async () => {
  await end(6, { completionReason: 'error', status: 'error' });
  const [untold, ...others] = await untoldEnds(db, deploymentId);
  expect(others).toEqual([]);

  await tellEnd(db, untold);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0][1]).toMatchObject({
    operationId: child,
    parentOperationId: turn,
    reason: 'error',
    threadId,
    toolMessageId: ids.tool,
  });
});

it('tells the end of an external member of a group', async () => {
  await end(6, {}, member);
  const [untold] = await untoldEnds(db, deploymentId);

  await tellEnd(db, untold);
  expect(report.mock.calls[0][1]).toMatchObject({
    anchorMessageId: ids.tool,
    groupToolMessageId: ids.tool,
    mode: 'in_group',
    operationId: child,
    reason: 'done',
  });
});

it('tells of a child that was given up as a failure', async () => {
  await end(6, { completionReason: 'lease_expired', status: 'abandoned' });
  const [untold] = await untoldEnds(db, deploymentId);
  expect(untold.bridge.reason).toBe('error');
});

it('gives the notice of the child five minutes', async () => {
  await end(4);
  expect(await untoldEnds(db, deploymentId)).toEqual([]);
});

it('leaves out what the turn has heard', async () => {
  await end(6);
  await setRow({ status: 'completed' });
  expect(await untoldEnds(db, deploymentId)).toEqual([]);
});

it('leaves out a child that still runs, and one of the Go engine, which tells it itself', async () => {
  await end(6, { status: 'running' });
  await end(6, { id: 'op_1798459200000_agt_a_tpc_child_go_0123456789abcdef' });
  expect(await untoldEnds(db, deploymentId)).toEqual([]);
});

it('leaves out turns that ended, and those of another deployment', async () => {
  await end(6);
  await setParent({ status: 'interrupted' });
  expect(await untoldEnds(db, deploymentId)).toEqual([]);

  await setParent({ status: 'waiting_for_async_tool' });
  expect(await untoldEnds(db, 'other')).toEqual([]);
  expect(await untoldEnds(db, deploymentId)).toHaveLength(1);
});
