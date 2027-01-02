// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, agents, messages, threads } from '@/database/schemas';
import { AgentRuntimeService } from '@/server/services/agentRuntime/AgentRuntimeService';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { groupStarted, reportExternalChild } from './childResult';
import {
  clean,
  ids,
  parse,
  scope,
  seed,
  services as hostServices,
  toolRow,
} from './host.testHelper';
import { TurnEvents } from './turnEvents';

interface Member {
  /** Ran on the previous path, which keeps no state of it. */
  external?: boolean;
  isolated?: boolean;
  /** Undefined for a member that could not start. */
  reason?: 'done' | 'error';
  /** What it wrote, in order. */
  texts?: string[];
}

const db = await getTestDB();
const cost = { total: 0.5 };
const usage = {
  llm: { tokens: { input: 10, output: 5, total: 15 } },
  tools: { totalCalls: 3 },
};
const failure = { message: 'rate limited', type: 'ProviderBizError' };

const anchorOf = (members: Member[], index: number) =>
  members.length > 1 ? `anchor-${index}` : ids.tool;
const operationOf = (index: number, { external }: Member) =>
  `op_1798459200000_agt_a_tpc_member${index}_${external ? 'external' : 'go_0123456789abcdef'}`;
const threadOf = (index: number, { isolated }: Member) =>
  isolated ? `member-thread-${index}` : undefined;
const metadataOf = (index: number) => ({
  groupMemberAnchor: { agentId: `member-${index}`, index },
});
const bridgeOf = (members: Member[], index: number) => ({
  anchorMessageId: anchorOf(members, index),
  expectedMembers: members.length,
  groupToolMessageId: ids.tool,
  mode: members[index].isolated ? ('isolated' as const) : ('in_group' as const),
  onComplete: 'resume' as const,
  parentOperationId: ids.turn,
  threadId: threadOf(index, members[index]),
});

/** The conversation after every member that could start has ended. */
async function seedGroup(members: Member[]) {
  await seed(db, { operation: { status: 'waiting_for_async_tool' } });
  const model = new MessageModel(db, ids.user);
  for (const [index, member] of members.entries()) {
    const agentId = `member-${index}`;
    await db.insert(agents).values({ id: agentId, userId: ids.user });
    if (!member.reason) continue;
    const threadId = threadOf(index, member);
    if (threadId)
      await db
        .insert(threads)
        .values({ id: threadId, topicId: ids.topic, type: 'isolation', userId: ids.user });
    const failed = member.reason === 'error';
    await db.insert(agentOperations).values({
      agentId,
      completionReason: member.reason,
      cost: cost as never,
      error: failed ? (failure as never) : undefined,
      id: operationOf(index, member),
      metadata: {
        groupMemberBridge: bridgeOf(members, index),
        ...(!member.external && { turn: { assistantMessageId: `member-${index}-answer-0` } }),
      } as never,
      model: 'member-model',
      parentOperationId: ids.turn,
      provider: 'provider',
      startedAt: new Date(2000),
      status: member.reason,
      threadId,
      topicId: ids.topic,
      usage: usage as never,
      userId: ids.user,
    });
    let parentId = ids.assistant;
    for (const [n, content] of (member.texts ?? []).entries()) {
      const id = `member-${index}-answer-${n}`;
      await model.create(
        {
          agentId,
          content,
          metadata: { operationId: operationOf(index, member) } as never,
          parentId,
          role: 'assistant',
          threadId,
          topicId: ids.topic,
        },
        id,
      );
      parentId = id;
    }
  }
}

const refused = {
  error: { message: 'full' },
  state: { status: 'error' },
  text: 'It could not start.',
};

/** The rows of the group action once the previous engine has all its members. */
async function previously(members: Member[]) {
  await seedGroup(members);
  const model = new MessageModel(db, ids.user);
  if (members.length > 1)
    for (const [index, { reason }] of members.entries())
      await model.create(
        {
          agentId: ids.agent,
          content: reason ? '' : refused.text,
          metadata: metadataOf(index) as never,
          parentId: ids.tool,
          plugin: { apiName: 'broadcast', arguments: '{}', identifier: 'group' } as never,
          pluginError: reason ? undefined : refused.error,
          pluginState: reason ? undefined : refused.state,
          role: 'tool',
          tool_call_id: `${ids.toolCall}::m${index}`,
          topicId: ids.topic,
        },
        anchorOf(members, index),
      );
  const service = new AgentRuntimeService(db, ids.user);
  const resume = vi.spyOn(service as any, 'tryResumeParentFromAsyncTool').mockResolvedValue(true);
  for (const [index, member] of members.entries()) {
    if (!member.reason) continue;
    await service.completeGroupActionMember({
      ...bridgeOf(members, index),
      finalState: member.external
        ? undefined
        : ({
            cost,
            error: member.reason === 'error' ? failure : undefined,
            modelRuntimeConfig: { model: 'member-model', provider: 'provider' },
            origin: {
              agentId: `member-${index}`,
              assistantMessageId: `member-${index}-answer-0`,
              threadId: threadOf(index, member),
              topicId: ids.topic,
              userId: ids.user,
            },
            usage,
          } as never),
      operationId: operationOf(index, member),
      reason: member.reason,
    });
  }
  expect(resume).toHaveBeenCalled();
  const stored = [ids.tool, ...members.keys().map((index) => anchorOf(members, index))];
  const rows = new Map<string, object>();
  for (const id of stored) {
    const { content, error, state } = await toolRow(db, id);
    rows.set(id, { content, error, state });
  }
  return rows;
}

/** The messages that came with the last result of the turn, by the call it answers. */
const spoken = new Map<string, { agentId: string; content: string; id: string }[]>();

/** The results the turn gets for the same members. */
async function now(members: Member[], order = members.map((_, index) => index)) {
  await seedGroup(members);
  const followUps = { deliverBackgroundResults: vi.fn(), startNext: vi.fn() };
  const services = { ...hostServices(db), attachTrace: vi.fn(), cancelTools: vi.fn(), followUps };
  const parentScope = { ...scope, parentDispatchId: 'dispatch' } as never;
  if (members.length > 1)
    await groupStarted(services as never, { id: ids.turn } as never, 'dispatch', parentScope, {
      members: members.map(({ reason }, index) => ({
        id: anchorOf(members, index),
        metadata: metadataOf(index),
        toolCallId: `${ids.toolCall}::m${index}`,
        ...(!reason && {
          content: refused.text,
          error: refused.error,
          settled: true,
          state: refused.state,
        }),
      })),
      parentOperationId: ids.turn,
      toolMessageId: ids.tool,
    });
  for (const index of order) {
    const member = members[index];
    const operationId = operationOf(index, member);
    if (!member.reason) continue;
    if (member.external) {
      const { reason } = member;
      await reportExternalChild(services, { ...bridgeOf(members, index), operationId, reason });
      continue;
    }
    await new TurnEvents(services as never).handle(
      create(TurnEventSchema, {
        epoch: 1n,
        eventId: `event-${operationId}`,
        kind: {
          case: 'finished',
          value: {
            elapsedMs: 4000n,
            finalMessageId: `member-${index}-answer-${member.texts!.length - 1}`,
            reason: member.reason,
            status: member.reason,
          },
        },
        occurredAtMs: 5000n,
        scope: {
          ...scope,
          agentId: `member-${index}`,
          parentDispatchId: 'dispatch',
          parentTurnId: ids.turn,
          threadId: threadOf(index, member),
        },
        turnId: operationId,
      }),
    );
  }
  spoken.clear();
  const rows = new Map<string, object>();
  for (const [index, member] of members.entries())
    if (!member.reason)
      rows.set(anchorOf(members, index), {
        content: refused.text,
        error: refused.error,
        state: refused.state,
      });
  for (const [{ kind }] of vi.mocked(services.signal).mock.calls) {
    if (kind.case !== 'toolResult') continue;
    const { content, dispatchId, errorJson, messagesJson, stateJson } = kind.value;
    if (messagesJson) spoken.set(dispatchId, parse(messagesJson) as never);
    const id = dispatchId === 'dispatch' ? ids.tool : dispatchId;
    expect(rows.has(id)).toBe(false);
    rows.set(id, { content, error: parse(errorJson) ?? null, state: parse(stateJson) });
  }
  return rows;
}

// The first writes to a new test database are slow. On a busy machine they alone used up the time
// of the first case.
beforeAll(() => seedGroup([{ reason: 'done', texts: ['Warm-up'] }]), 60_000);

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  await drainAfterTasks();
  await db.delete(messages).where(eq(messages.userId, ids.user));
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

const done = (...texts: string[]): Member => ({ reason: 'done', texts });

/** The rows, with only the presence of an end time: the two engines run one after the other. */
const untimed = (rows: Map<string, object>) =>
  Object.fromEntries(
    [...rows].map(([id, row]) => {
      const { state } = row as { state?: { endedAt?: number } };
      return [
        id,
        state?.endedAt ? { ...row, state: { ...state, endedAt: expect.any(Number) } } : row,
      ];
    }),
  );

it.each<[string, Member[], string[]]>([
  ['speak', [done('Hello')], ['responded in the group']],
  ['delegate', [{ ...done('Draft', 'My report'), isolated: true }], ['My report']],
  [
    'speak of an external agent',
    [{ ...done('Hello'), external: true }],
    ['responded in the group'],
  ],
  [
    'broadcast',
    [done('Looking', 'First view'), done('Second view')],
    ['First view', 'Second view'],
  ],
  ['broadcast to a silent member', [done('First view'), done('')], ['First view', 'responded']],
  [
    'broadcast to a member that adds nothing at last',
    [done('First view', ''), done('Second view')],
    ['First view', 'Second view'],
  ],
  [
    'broadcast with an external agent',
    [done('First view'), { ...done('Outside view'), external: true }],
    ['First view', 'Outside view'],
  ],
  [
    'executeAgentTasks',
    [
      { ...done('Report A'), isolated: true },
      { ...done('Report B'), external: true, isolated: true },
    ],
    ['Report A', 'Report B'],
  ],
  [
    'members that failed or could not start',
    [
      done('First view'),
      { reason: 'error', texts: ['Half a'] },
      { external: true, isolated: true, reason: 'error', texts: [] },
      {},
    ],
    ['1 of 4', 'First view', 'rate limited', refused.text],
  ],
])('tells a supervisor what the previous engine tells it: %s', async (_, members, texts) => {
  const legacy = await previously(members);
  const { content } = legacy.get(ids.tool) as { content: string };
  for (const text of texts) expect(content).toContain(text);
  expect(untimed(await now(members))).toEqual(untimed(legacy));
  // Whoever ends last.
  const reversed = [...members.keys()].reverse();
  expect(untimed(await now(members, reversed))).toEqual(untimed(legacy));
});

it('hands over what a member said only where the supervisor reads the conversation', async () => {
  for (const external of [false, true]) {
    await now([{ ...done('Hello'), external }]);
    expect(spoken.get('dispatch')).toMatchObject([
      { agentId: 'member-0', content: 'Hello', id: 'member-0-answer-0', parentId: ids.assistant },
    ]);
  }
  // A failed one leaves what it has written.
  await now([{ reason: 'error', texts: ['Half a'] }]);
  expect(spoken.get('dispatch')).toMatchObject([{ content: 'Half a' }]);

  await now([done('First view'), done('Second view')]);
  expect(spoken.size).toBe(0);
  await now([{ ...done('Report'), isolated: true }]);
  expect(spoken.size).toBe(0);
});
