/**
 * Starts turns of the Go engine up to the request it would receive. The test file mocks
 * `turnClient` to give `start`, and what LobeHub would reach outside of the database.
 */
import { create } from '@bufbuild/protobuf';
import { type StartRequest, StartResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { RequestTrigger } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { expect, type Mock } from 'vitest';

import {
  agentOperations,
  agents,
  aiProviders,
  files,
  messages,
  messagesFiles,
  threads,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { HostOperation } from '../host/operation';
import type { Materials } from './materials';

export const userId = 'user_start_request';
export const [agentId, topicId] = ['agt_start_request', 'tpc_start_request'];
export const secret = 'sk-test-this-must-never-be-readable';
export const sandboxed = {
  agencyConfig: { executionTarget: 'sandbox' as const },
  plugins: ['lobe-cloud-sandbox'],
};
/** Files of a thread, which the messages of the topic do not show. */
export const [filesId, threadId] = ['msg_start_request_files', 'thd_start_request_files'];

export const startsOf = (db: LobeChatDatabase, start: Mock) => {
  const operationOf = async (id: string) =>
    (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0] as HostOperation;

  /** What the engine receives for a message to the agent. */
  async function begin(
    params: Partial<InternalExecAgentParams> = {},
    chatConfig: object = {},
    agent: Partial<typeof agents.$inferInsert> = {},
    { shareGate }: Partial<InternalExecAgentParams> = {},
  ) {
    await db
      .update(agents)
      .set({ ...agent, chatConfig: { newTopicHarness: 'go-v1', ...chatConfig } })
      .where(eq(agents.id, agentId));
    const { operationId } = await new AiAgentService(db, userId, {
      includeShareVisitor: !!shareGate,
    }).execAgent({
      agentId,
      appContext: { topicId },
      clientCapabilities: ['go-v1'],
      interactiveStart: true,
      prompt: 'Hello',
      trigger: RequestTrigger.Chat,
      ...params,
    });
    for (const [work] of (afterUnscoped as unknown as Mock).mock.calls.splice(0)) await work();
    expect(start).toHaveBeenCalledOnce();
    const request = start.mock.calls[0][0] as StartRequest;
    const materials = JSON.parse(request.context!.materialsJson) as Materials & { toolRun: string };
    return { materials, operation: await operationOf(operationId), request };
  }

  const upload = async (name: string) => {
    const own = { id: threadId, topicId, type: 'standalone' as const, userId };
    await db.insert(threads).values(own).onConflictDoNothing();
    await db
      .insert(messages)
      .values({ agentId, id: filesId, role: 'user', threadId, topicId, userId })
      .onConflictDoNothing();
    const fileId = 'file_start_request_' + name;
    await db
      .insert(files)
      .values({ fileType: 'text/plain', id: fileId, name, size: 1, url: name, userId });
    await db.insert(messagesFiles).values({ fileId, messageId: filesId, userId });
  };
  const forget = (name: string) =>
    db.delete(files).where(eq(files.id, 'file_start_request_' + name));

  const seed = async () => {
    start.mockImplementation(async () => create(StartResponseSchema, {}));
    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: 'openai',
      keyVaults: await vault.encrypt(JSON.stringify({ apiKey: secret })),
      source: 'builtin',
      userId,
    });
    await db.insert(agents).values({ id: agentId, model: 'gpt-4o', provider: 'openai', userId });
    await db.insert(topics).values({
      agentId,
      id: topicId,
      metadata: { harness: 'go-v1' },
      title: 'A conversation',
      userId,
    });
  };
  const clean = async () => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(inArray(users.id, [userId]));
  };
  return { begin, clean, forget, operationOf, seed, upload };
};
