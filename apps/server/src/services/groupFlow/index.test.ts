// @vitest-environment node
import type { GroupFlowStep } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { MessageModel } from '@/database/models/message';
import { AgentGroupRepository } from '@/database/repositories/agentGroup';
import { agents, topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import type { ServerAgentMemberRunParams, ToolExecutionContext } from '../toolExecution/types';
import { GroupFlowService } from './index';

const userId = 'group-flow-user';
const topicId = 'group-flow-topic';
const db: LobeChatDatabase = await getTestDB();
const messageModel = new MessageModel(db, userId);
const groupModel = new ChatGroupModel(db, userId);

const steps: GroupFlowStep[] = [
  { agentIds: ['writer'], id: 'draft', instruction: 'Write it', title: 'Draft', type: 'agents' },
  {
    agentIds: ['checker'],
    id: 'check',
    onFail: { backTo: 'draft', maxRetries: 1 },
    passCriteria: 'has sources',
    title: 'Check',
    type: 'agents',
  },
  { id: 'approve', title: 'Approve', type: 'confirm' },
];

let groupId: string;
let leaderId: string;
let parentId: string | undefined;
let clock: number;
let answers: string[];

/** Writes what the runtime writes: the tool row, and the member's answer on it. */
const run = vi.fn(async (params: ServerAgentMemberRunParams) => {
  await write({
    content: answers.shift() ?? 'done',
    pluginState: { ...params.state, endedAt: clock, status: 'completed' },
    role: 'tool',
  });
  return { started: true, startedCount: 1 };
});

const write = async (value: Record<string, any>) => {
  clock += 1000;
  const row = await messageModel.create({
    agentId: leaderId,
    groupId,
    parentId,
    topicId,
    ...(value.role === 'tool' && {
      plugin: { apiName: 'runFlowStep', arguments: '{}', identifier: 'builtin-group-management' },
      tool_call_id: `call-${clock}`,
    }),
    createdAt: clock,
    ...value,
  } as any);
  parentId = row.id;
  return row;
};

const context = (overrides?: Partial<ToolExecutionContext>) =>
  ({
    agentMember: { run },
    assistantMessageId: parentId,
    groupId,
    operationId: 'op-1',
    serverDB: db,
    topicId,
    userId,
    ...overrides,
  }) as ToolExecutionContext;

const call = async (params = {}, overrides?: Partial<ToolExecutionContext>) => {
  await write({ content: '', role: 'assistant' });
  const ctx = context(overrides);
  const result = await GroupFlowService.fromToolContext(ctx)!.runStep(params, ctx);
  if (!result.deferred)
    await write({ content: result.content, pluginState: result.state, role: 'tool' });
  return result;
};

beforeEach(async () => {
  run.mockClear();
  answers = [];
  parentId = undefined;
  clock = Date.now() - 1_000_000;
  await db.delete(users);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values([
    { id: 'writer', title: 'Writer', userId, virtual: false },
    { id: 'checker', title: 'Checker', userId, virtual: false },
  ]);
  const created = await new AgentGroupRepository(db, userId).createGroupWithSupervisor(
    { title: 'Weekly' },
    ['writer', 'checker'],
  );
  groupId = created.group.id;
  leaderId = created.supervisorAgentId;
  await db.insert(topics).values({ groupId, id: topicId, userId });
  await groupModel.mergeConfig(groupId, { flow: { steps } });
  await write({ content: 'Report on Pagelet', role: 'user' });
});

describe('GroupFlowService.runStep', () => {
  it('works through the flow from what is in the database', async () => {
    answers = [
      'draft v1',
      'No source\n<verdict>fail</verdict>',
      'draft v2',
      '<verdict>pass</verdict>',
    ];

    expect((await call()).state?.flow).toMatchObject({ attempt: 1, stepId: 'draft' });
    expect(run.mock.calls[0][0]).toMatchObject({ mode: 'isolated', onComplete: 'resume' });
    expect(run.mock.calls[0][0].members[0].instruction).toContain('Report on Pagelet');

    await call();
    expect(run.mock.calls[1][0].members[0]).toMatchObject({ agentId: 'checker' });
    expect(run.mock.calls[1][0].members[0].instruction).toContain('draft v1');

    expect((await call()).state?.flow).toMatchObject({ attempt: 2, stepId: 'draft' });
    expect(run.mock.calls[2][0].members[0].instruction).toContain('No source');

    await call();
    const confirm = await call();
    expect(confirm.deferred).toBeUndefined();
    expect(confirm.state?.flow).toMatchObject({ stepId: 'approve' });
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('waits for the word of the user after the flow was set up by talk', async () => {
    await write({
      content: 'Saved.',
      plugin: { apiName: 'updateFlow', arguments: '{}', identifier: 'builtin-group-management' },
      role: 'tool',
    });
    const early = await call({ newRun: true });
    expect(early).toMatchObject({ success: true });
    expect(early.content).toContain('Not started');
    expect(run).not.toHaveBeenCalled();

    await write({ content: 'Try it', role: 'user' });
    expect((await call()).deferred).toBe(true);
  });

  it('runs only the first call of a message', async () => {
    const tools = [
      { apiName: 'runFlowStep', id: 'first', identifier: 'builtin-group-management' },
      { apiName: 'runFlowStep', id: 'second', identifier: 'builtin-group-management' },
    ];
    const reply = await write({ content: '', role: 'assistant', tools });
    const ctx = context({ assistantMessageId: reply.id, toolCallId: 'second' });
    const result = await GroupFlowService.fromToolContext(ctx)!.runStep({}, ctx);
    expect(result).toMatchObject({ error: { code: 'FLOW_STEP_ONE_AT_A_TIME' }, success: false });
    expect(run).not.toHaveBeenCalled();
  });

  it('picks up a step another run left open, but not one of its own', async () => {
    run.mockImplementationOnce(async (params) => {
      await write({
        content: '',
        pluginState: { ...params.state, status: 'pending' },
        role: 'tool',
      });
      return { started: true, startedCount: 1 };
    });
    await call();
    expect((await call()).error).toMatchObject({ code: 'FLOW_BUSY' });
    await write({ content: 'go on', role: 'user' });
    const result = await call({}, { operationId: 'op-2' });
    expect(result.state?.flow).toMatchObject({ retry: true, stepId: 'draft' });
  });

  it('forgets a run whose answer was regenerated', async () => {
    const question = parentId;
    await call();
    parentId = question;
    expect((await call()).state?.flow).toMatchObject({ attempt: 1, stepId: 'draft' });
    const [first, second] = run.mock.calls.map(([params]) => (params.state as any).flow.runId);
    expect(second).not.toBe(first);
  });
});

describe('GroupFlowService.updateFlow', () => {
  const update = (params: any) => GroupFlowService.fromToolContext(context())!.updateFlow(params);

  it('saves the steps and reports before and after', async () => {
    const result = await update({
      limits: { maxCost: 1 },
      steps: [{ agentIds: ['writer'], id: 'draft', title: 'Draft', type: 'agents' }],
    });
    expect(result.state).toMatchObject({
      after: { limits: { maxCost: 1 } },
      before: { flow: { steps } },
      type: 'updateFlow',
    });
    const config = (await groupModel.findById(groupId))?.config;
    expect(config?.flow?.steps).toHaveLength(1);
    expect(config?.limits).toEqual({ maxCost: 1 });
  });

  it('changes nothing when a step names a stranger', async () => {
    const result = await update({ steps: [{ agentIds: ['nobody'], title: 'X', type: 'agents' }] });
    expect(result.success).toBe(false);
    expect((await groupModel.findById(groupId))?.config?.flow?.steps).toHaveLength(3);
  });

  it('removes a limit with null and refuses one out of range', async () => {
    await update({ limits: { maxCost: 1, maxDuration: 5 } });
    await update({ limits: { maxCost: null } });
    expect((await groupModel.findById(groupId))?.config?.limits).toEqual({ maxDuration: 5 });
    expect((await update({ limits: { compressionThreshold: 2 } })).success).toBe(false);
  });
});
