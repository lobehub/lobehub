/**
 * @vitest-environment node
 */
import { type AgentState, getRunIdentity } from '@lobechat/agent-runtime';
import type { UIChatMessage } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { ServerCompressionTransport } from '@/server/modules/AgentRuntime/adapters/ServerCompressionTransport';
import { ServerMessageTransport } from '@/server/modules/AgentRuntime/adapters/ServerMessageTransport';

import {
  type MessagesDeps,
  queryMessagesFromDB,
  queryStepEntryMessages,
  refreshMessagesFromDB,
  resolveLastAssistantMessageFromDB,
} from '../messages';

const finalizeCompression = vi.hoisted(() => vi.fn());
const queryTopicMessageTree = vi.hoisted(() => vi.fn());
// The compaction adapter builds its own model; the tree is all it reads there.
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return { queryTopicMessageTree };
  }),
}));
vi.mock('@/server/services/message', () => ({
  MessageService: vi.fn().mockImplementation(function () {
    return { finalizeCompression };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

const row = (
  id: string,
  role: string,
  parentId: string | null,
  at: number,
  extra: Record<string, unknown> = {},
) =>
  ({
    agentId: 'agent',
    content: id,
    createdAt: at,
    id,
    parentId,
    role,
    updatedAt: at,
    ...extra,
  }) as unknown as UIChatMessage;

/** The question was answered again (`new`), and the user switched back to `old`. */
const regenerated = () => [
  row('question', 'user', null, 1, { metadata: { activeBranchIndex: 0 } }),
  row('old', 'assistant', 'question', 2),
  row('new', 'assistant', 'question', 3, { metadata: { operationId: 'op' } }),
  row('new-2', 'assistant', 'new', 4, { metadata: { operationId: 'op' } }),
];

const createState = (origin: Partial<NonNullable<AgentState['origin']>> = {}) =>
  ({
    createdAt: new Date(3).toISOString(),
    messages: [row('question', 'user', null, 1)],
    operationId: 'op',
    origin: { agentId: 'agent', topicId: 'topic', ...origin },
  }) as unknown as AgentState;

const createDeps = (rows: UIChatMessage[]) => {
  const messageModel = { query: vi.fn().mockResolvedValue(rows), queryTopicMessageTree };
  return {
    messageModel,
    messageService: { prepareUiMessages: async (messages: UIChatMessage[]) => messages },
    queryMessagesFromDB: async () => rows,
    serverDB: {},
    userId: 'user',
  } as unknown as MessagesDeps;
};

const idsOf = (messages: unknown[] = []): string[] =>
  (messages as UIChatMessage[]).flatMap((message) =>
    message.children?.length ? message.children.map(({ id }) => id) : [message.id],
  );

describe('reads that become the history of a run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const entries: [string, (rows: UIChatMessage[], state: AgentState) => Promise<unknown[]>][] = [
    [
      'the start of a step',
      async (rows, state) => {
        await queryStepEntryMessages(createDeps(rows), state);
        return state.messages;
      },
    ],
    [
      'a resumed wait, a steer or the end of a run',
      (rows, state) => refreshMessagesFromDB(createDeps(rows), state),
    ],
    ...([true, false] as const).map((flatten): (typeof entries)[number] => [
      `an executor query, flatten=${flatten}`,
      (rows, state) =>
        new ServerMessageTransport(createDeps(rows).messageModel, {
          run: getRunIdentity(state),
        }).query({ topicId: 'topic' }, { flatten }),
    ]),
    [
      'a finished compaction',
      async (rows, state) => {
        finalizeCompression.mockResolvedValue({ messages: rows });
        const transport = new ServerCompressionTransport(
          {} as LobeChatDatabase,
          'user',
          undefined,
          getRunIdentity(state),
        );
        const { messages } = await transport.finalizeGroup({
          content: '',
          messageGroupId: 'group',
          topicId: 'topic',
        });
        return messages!;
      },
    ],
  ];

  it.each(entries)('follow the branch the run writes: %s', async (_, readHistory) => {
    expect(idsOf(await readHistory(regenerated(), createState()))).toEqual([
      'question',
      'new',
      'new-2',
    ]);
    expect(queryTopicMessageTree).not.toHaveBeenCalled();
  });

  it.each(entries)('hide a group member that is still running: %s', async (_, readHistory) => {
    const member = (operationId: string) => ({
      metadata: { operationId, orchestrationRole: 'member' },
    });
    const rows = [
      row('question', 'user', null, 1),
      row('supervisor', 'assistant', 'question', 2, {
        tools: [{ apiName: 'speak', arguments: '{}', id: 'call', identifier: 'group' }],
      }),
      row('result', 'tool', 'supervisor', 2, { tool_call_id: 'call' }),
      row('alpha', 'assistant', 'supervisor', 3, { agentId: 'alpha', ...member('op') }),
      row('beta', 'assistant', 'supervisor', 3, {
        agentId: 'beta',
        updatedAt: 9,
        ...member('op-beta'),
      }),
    ];
    const state = createState({ agentId: 'alpha', lineage: { orchestrationRole: 'member' } });

    const ids = idsOf(await readHistory(rows, state));
    expect(ids).toContain('alpha');
    expect(ids).not.toContain('beta');
  });

  it('takes the start of a member from its placeholder, not from the later operation', async () => {
    const member = { orchestrationRole: 'member' };
    const rows = [
      row('supervisor', 'assistant', null, 1, { agentId: 'supervisor' }),
      row('alpha', 'assistant', 'supervisor', 3, { agentId: 'alpha', metadata: member }),
      // Finished after Alpha loaded its history and before its operation existed.
      row('beta', 'assistant', 'supervisor', 4, { agentId: 'beta', metadata: member }),
    ];
    const state = createState({
      agentId: 'alpha',
      assistantMessageId: 'alpha',
      lineage: { orchestrationRole: 'member' },
    });
    const read = async () =>
      idsOf(
        await refreshMessagesFromDB(createDeps(rows), {
          ...state,
          createdAt: new Date(5).toISOString(),
        }),
      );
    expect(await read()).toEqual(['supervisor', 'alpha']);
  });

  it.each(entries)('leave out an answer a compaction set apart: %s', async (_, readHistory) => {
    const rows = [
      row('question', 'user', null, 1),
      row('old', 'assistant', 'question', 2),
      row('group', 'compressedGroup', null, 3, { lastMessageId: 'new' }),
      row('new-2', 'assistant', 'new', 4, { metadata: { operationId: 'op' } }),
    ];
    queryTopicMessageTree.mockResolvedValue([
      { id: 'question', parentId: null },
      { id: 'old', parentId: 'question' },
      { id: 'new', parentId: 'question' },
      { id: 'new-2', parentId: 'new' },
    ]);
    const ids = idsOf(await readHistory(rows, createState()));
    expect(ids).toEqual(['question', 'group', 'new-2']);
  });

  it('finds the final answer of the run, not of the branch on display', async () => {
    const answer = await resolveLastAssistantMessageFromDB(
      createDeps(regenerated()),
      createState(),
    );
    expect(answer).toMatchObject({ id: 'new-2' });
  });

  it('asks model-history reads to expand pending compression groups', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const deps = {
      messageModel: { query, queryTopicMessageTree },
      messageService: { prepareUiMessages: async (messages: UIChatMessage[]) => messages },
      serverDB: {},
      userId: 'user',
    } as unknown as MessagesDeps;

    await queryMessagesFromDB(deps, createState());
    expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expandPendingCompressionGroups: true,
        skipCompressedMembers: true,
      }),
      expect.anything(),
    );

    query.mockClear();
    await new ServerMessageTransport({ query, queryTopicMessageTree } as any, {}).query({
      topicId: 'topic',
    });
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ expandPendingCompressionGroups: true }),
      expect.anything(),
    );
  });

  it('keeps a pending compression group in the UI snapshot but expands it for the model', async () => {
    const uiRows = [
      row('question', 'user', null, 1),
      row('pending-group', 'compressedGroup', null, 2, { content: '...' }),
      row('follow-up', 'user', null, 3),
    ];
    const modelRows = [
      row('question', 'user', null, 1),
      row('compressed-answer', 'assistant', 'question', 2),
      row('follow-up', 'user', null, 3),
    ];
    const query = vi.fn().mockResolvedValueOnce(uiRows).mockResolvedValueOnce(modelRows);
    const deps = {
      messageModel: { query, queryTopicMessageTree },
      messageService: {
        prepareUiMessages: vi.fn(async (messages: UIChatMessage[]) => messages),
      },
      serverDB: {},
      userId: 'user',
    } as unknown as MessagesDeps;
    const state = createState();

    const result = await queryStepEntryMessages(deps, state);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).not.toHaveProperty('expandPendingCompressionGroups');
    expect(query.mock.calls[1][0]).toMatchObject({ expandPendingCompressionGroups: true });
    expect(idsOf(result.messages)).toEqual(['question', 'compressed-answer', 'follow-up']);
    expect(result.uiMessages?.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['question', 'pending-group', 'follow-up']),
    );
  });
});
