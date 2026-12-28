import { asc, eq } from 'drizzle-orm';

import {
  agentOperations,
  agents,
  chatGroups,
  chatGroupsAgents,
  messagePlugins,
  messages,
  threads,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import type { Reply } from './vendor.testHelper';

export const userId = 'user_flow';
export const agentId = 'agt_flow';
export const topicId = 'tpc_flow';
export const now = new Date('2026-03-04T05:06:07Z');
export type Engine = 'go-v1' | 'legacy';

/** What a scenario does with a run that is under way. */
export interface Stage {
  db: LobeChatDatabase;
  engine: Engine;
  /** Lets an hour pass, after which nobody keeps what earlier requests added to the context. */
  hourLater: () => Promise<void>;
  /** Moves the conversation to the engine that is played. */
  moveTopic: () => Promise<void>;
  /** Keeps what is stored at this moment for the comparison. */
  note: () => Promise<void>;
  operationId: string;
  /** Sends another request of the user, such as a decision. */
  send: (params: Partial<InternalExecAgentParams>) => Promise<string>;
  service: AiAgentService;
  /** Waits for a status of the newest run. */
  until: (...statuses: string[]) => Promise<void>;
  vendorAsked: (times: number) => Promise<void>;
  waitingCalls: () => Promise<{ batchId: string; messageId: string; toolCallId: string }[]>;
}
export interface Scenario {
  act?: (stage: Stage) => Promise<unknown>;
  agent?: Partial<typeof agents.$inferInsert>;
  /** The conversation starts on the previous engine, whichever is played. */
  before?: true;
  end?: string;
  /** Adds rows to the conversation before the message is sent. */
  prepare?: (db: LobeChatDatabase) => Promise<unknown>;
  /** What of the stored conversation is compared, by default all of it. */
  read?: (db: LobeChatDatabase) => Promise<unknown>;
  replies: Reply[];
  /** Answers by what is asked, where several runs ask at the same time. */
  replyTo?: (body: string) => Reply | undefined;
  send?: Partial<InternalExecAgentParams>;
  /** Whose request it is. Those of each one are compared by themselves. */
  speakerOf?: (body: string) => string;
}

/** Makes the agent of the conversation lead a group of others. */
export const leadGroup = async (db: LobeChatDatabase, chatGroupId: string, members: string[]) => {
  await db.insert(chatGroups).values({ id: chatGroupId, title: 'Numbers', userId });
  await db.update(topics).set({ groupId: chatGroupId }).where(eq(topics.id, topicId));
  await db.insert(agents).values(
    members.map((id) => ({
      id,
      model: 'gpt-4o',
      provider: 'openai',
      systemRole: 'You are good with numbers.',
      title: id,
      userId,
    })),
  );
  await db.insert(chatGroupsAgents).values(
    [agentId, ...members].map((id, order) => ({
      agentId: id,
      chatGroupId,
      order,
      role: order ? 'participant' : 'supervisor',
      userId,
    })),
  );
};

/** What both engines read of the metadata to tell the parts of a conversation apart. */
const pick = (metadata: Record<string, unknown> | null) => ({
  orchestrationRole: metadata?.orchestrationRole,
  steer: metadata?.steer,
  steerOperationId: metadata?.steerOperationId,
});

/** Every run of the user, oldest first. */
export const operationsOf = (db: LobeChatDatabase) =>
  db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.userId, userId))
    .orderBy(asc(agentOperations.createdAt));

export const rowsOf = (db: LobeChatDatabase) =>
  db
    .select()
    .from(messages)
    .where(eq(messages.topicId, topicId))
    .orderBy(asc(messages.createdAt), asc(messages.id));

/** The rows of the conversation, without what differs between any two runs. */
export const storedIn = async (db: LobeChatDatabase) => {
  const rows = await rowsOf(db);
  const plugins = await db.select().from(messagePlugins).where(eq(messagePlugins.userId, userId));
  // Tools that run at once finish in any order.
  const callOf = (id: string) => plugins.find((plugin) => plugin.id === id)?.toolCallId ?? '';
  for (let start = 0; start < rows.length; start++) {
    let end = start;
    while (rows[end]?.role === 'tool' && rows[end].parentId === rows[start].parentId) end++;
    if (end - start < 2) continue;
    const together = rows.slice(start, end);
    rows.splice(
      start,
      together.length,
      ...together.sort((a, b) => callOf(a.id).localeCompare(callOf(b.id))),
    );
    start = end - 1;
  }
  const runs = await operationsOf(db);
  const names = new Map<string, string>();
  // One run of the Go engine goes on where the previous engine started another.
  for (const { id, threadId } of runs) names.set(id, threadId ? 'child' : 'op');
  const branches = await db.select().from(threads).where(eq(threads.userId, userId));
  branches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const [index, { id }] of branches.entries()) names.set(id, `thread#${index}`);
  // Rows of one instant have no order, so they are told apart by what they are.
  for (const role of ['user', 'assistant', 'tool'])
    for (const [index, { id }] of rows.filter((row) => row.role === role).entries())
      names.set(id, `${role}#${index}`);
  const text = JSON.stringify({
    messages: rows.map((row) => {
      const { content, error, model, parentId, provider, reasoning, role, tools, usage } = row;
      const plugin = plugins.find(({ id }) => id === row.id);
      return {
        content,
        error,
        id: row.id,
        model,
        parentId,
        plugin: plugin && {
          apiName: plugin.apiName,
          arguments: plugin.arguments,
          error: plugin.error,
          identifier: plugin.identifier,
          intervention: plugin.intervention,
          state: plugin.state,
          toolCallId: plugin.toolCallId,
        },
        provider,
        reasoning,
        role,
        ...pick(row.metadata as Record<string, unknown> | null),
        threadId: row.threadId,
        tools,
        usage: usage && { ...usage, duration: 0, latency: 0, tps: 0, ttft: 0 },
      };
    }),
    runs: [runs.filter(({ threadId }) => !threadId), runs.filter(({ threadId }) => threadId)]
      .filter((some) => some.length > 0)
      .map((some) => ({
        completionReason: some.at(-1)!.completionReason,
        error: some.at(-1)!.error,
        llmCalls: some.reduce((sum, run) => sum + (run.llmCalls ?? 0), 0),
        status: some.at(-1)!.status,
        stepCount: some.reduce((sum, run) => sum + (run.stepCount ?? 0), 0),
        toolCalls: some.reduce((sum, run) => sum + (run.toolCalls ?? 0), 0),
      })),
    threads: branches.map(({ sourceMessageId, status, title, type }) => ({
      sourceMessageId,
      status,
      title,
      type,
    })),
  });
  let out = text;
  for (const [id, name] of names) out = out.replaceAll(id, name);
  return JSON.parse(
    out
      .replaceAll(/legacy_\w+/g, 'resolution')
      // When the call of a connector has to be over depends on when it started.
      .replaceAll(/(?<="mcpInvocationDeadline":)\d+/g, '0'),
  ) as unknown;
};
