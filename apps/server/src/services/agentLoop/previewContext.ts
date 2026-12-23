import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { getModelPropertyWithFallback } from '@lobechat/model-runtime';
import type { LoopCompactionInput, LoopCompactionResult } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import { agents, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/loopBranch';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { assertCanUseAgentRunConversation } from '@/server/routers/lambda/aiAgent/guards';

import { createUserTurnAnchor } from '../aiAgent/pipeline/resolveUserMessageParentId';
import { compactionPoint } from './compactionPolicy';
import { publicEstimate } from './contextEstimate';
import { contextService } from './delivery';
import { loadSpine } from './loadSpine';
import { compactBranch, staleSelection } from './manualCompaction';
import { resolveRoute, version } from './plan';
import { revoked, type Scope, scopeKey, sha256 } from './state';
import { readThread } from './threadScope';

const name = z.string().min(1).max(256);
export const contextQuery = z
  .object({
    agentId: name,
    model: name,
    parentMessageId: name.optional(),
    provider: name,
    topicId: name.optional(),
    threadId: name.optional(),
  })
  .strict()
  .refine((q) => !(q.threadId || q.parentMessageId) || !!q.topicId);
type Query = z.infer<typeof contextQuery>;

// The rendered tail can precede a newer sibling, including when a branch
// switch is still local to this tab. Recheck scope on every read. Callers
// without a rendered selection use the same persisted branch as a send.
async function previewHead(
  db: LobeChatDatabase,
  { userId, workspaceId }: Scope,
  topicId: string,
  threadId?: string,
  parentMessageId?: string,
) {
  const [selected] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, topicId),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
        notTrashed(messages.isDeleted),
        workspaceId
          ? eq(messages.workspaceId, workspaceId)
          : and(isNull(messages.workspaceId), eq(messages.userId, userId)),
        parentMessageId
          ? and(eq(messages.id, parentMessageId), inArray(messages.role, ['user', 'assistant']))
          : sql`jsonb_exists(${messages.metadata},'activeBranchIndex')`,
      ),
    )
    .limit(1);
  if (parentMessageId) {
    if (!selected) revoked();
    return selected.id;
  }
  const model = new MessageModel(db, userId, workspaceId ?? undefined);
  if (selected) {
    return createUserTurnAnchor(model, {
      allowShareVisitor: false,
      threadId: threadId ?? null,
      topicId,
    }).resolveParentId();
  }
  const selection = { topicId, threadId };
  return (
    (await model.getLatestSpineMessageId(selection)) ??
    (await model.getLatestNonToolMessageId(selection))
  );
}

// A preview can precede the very first operation. Authorize through the
// agent and selected topic rather than creating a provisional operation.
async function source(
  db: LobeChatDatabase,
  caller: Scope,
  { agentId, topicId, threadId, parentMessageId }: Query,
) {
  const { userId, workspaceId } = caller;
  await assertCanUseWorkspaceAgent({ db, userId, workspaceId, agentId });
  const [agent] = await db
    .select({
      config: agents.chatConfig,
      role: agents.systemRole,
      updatedAt: agents.updatedAt,
    })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        notTrashed(agents.isDeleted),
        workspaceId
          ? eq(agents.workspaceId, workspaceId)
          : and(isNull(agents.workspaceId), eq(agents.userId, userId)),
      ),
    );
  if (!agent) revoked();
  if (!topicId) {
    if (threadId || parentMessageId || agent.config?.newTopicHarness !== 'go-v1') revoked();
    return { agent, revision: 0, generation: 1 };
  }
  await assertCanUseAgentRunConversation({ db, userId, workspaceId, topicId });
  const [topic] = await db
    .select({ metadata: topics.metadata, updatedAt: topics.updatedAt })
    .from(topics)
    .where(
      and(
        eq(topics.id, topicId),
        eq(topics.agentId, agentId),
        notTrashed(topics.isDeleted),
        isNull(topics.senderId),
        workspaceId
          ? eq(topics.workspaceId, workspaceId)
          : and(isNull(topics.workspaceId), eq(topics.userId, userId)),
      ),
    );
  if (topic?.metadata?.harness !== 'go-v1') revoked();
  const thread = threadId ? await readThread(db, caller, topicId, threadId) : undefined;
  const [branch, head] = await Promise.all([
    branchHead(db, caller, topicId, threadId),
    previewHead(db, caller, topicId, threadId, parentMessageId),
  ]);
  const inherited =
    !head && thread && ['continuation', 'standalone'].includes(thread.type) ? thread : undefined;
  return {
    agent,
    revision: branch?.historyRev ?? 0,
    generation: Math.max(1, branch?.generation ?? 1),
    active: branch?.activeTurnId ?? undefined,
    topicUpdated: topic.updatedAt,
    head: head ?? inherited?.source ?? undefined,
    historyThreadId: inherited ? inherited.parent : threadId,
    inheritedBoundary: !!inherited,
    sourceOnly: inherited?.type === 'standalone',
  };
}

type Anchor = Awaited<ReturnType<typeof source>>;

const selectedBranch = (
  db: LobeChatDatabase,
  { userId, workspaceId }: Scope,
  { agent, historyThreadId, inheritedBoundary, sourceOnly }: Anchor,
  topicId: string,
) => ({
  db,
  sourceOnly,
  inheritedBoundary,
  row: { topicId, threadId: historyThreadId, userId, workspaceId: workspaceId ?? null },
  state: {
    historyCount: agent.config?.enableHistoryCount ? agent.config.historyCount : undefined,
  },
});

/** Do not discover tools or sign/fetch attachments. Dynamic sources whose
 * definitions require execution are explicitly missing from this estimate. */
export async function previewContext(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  caller: Scope,
  input: Query,
) {
  const anchor = await source(db, caller, input);
  const { agent, revision, generation, head, active } = anchor;
  const route = await resolveRoute(db, caller, input.provider, input.model);
  const plan = create(PlanSchema, {
    route,
    generation: BigInt(generation),
    threadId: input.threadId,
    materials: agent.role
      ? [
          {
            kind: 'system',
            id: 'system',
            origin: 'agent',
            required: true,
            text: agent.role,
            version: version(agent.role),
          },
        ]
      : [],
  });
  const messages =
    head && input.topicId
      ? await loadSpine(selectedBranch(db, caller, anchor, input.topicId), plan, head)
      : [];
  const operationId =
    'preview-' + sha256(JSON.stringify([scopeKey(caller), input, head, revision]));
  const historyRev = BigInt(revision);
  const unknown: string[] = [];
  if (active) unknown.push('uncommitted_tail');
  if (agent.config?.toolMode !== 'chat' && route.capabilities.includes('tools'))
    unknown.push('dynamic_tools');
  const estimate = await contextService(deployment).preview({
    operationId,
    plan,
    messages,
    historyRev,
    unknown,
  });
  if (
    estimate.operationId !== operationId ||
    estimate.historyRev !== historyRev ||
    estimate.generation !== plan.generation ||
    estimate.provider !== route.provider ||
    estimate.model !== route.model
  )
    throw new ConnectError('Mismatched context projection', Code.FailedPrecondition);
  const current = await source(db, caller, input);
  if (
    movedSince(anchor, current) ||
    current.active !== active ||
    current.topicUpdated?.getTime() !== anchor.topicUpdated?.getTime() ||
    current.agent.updatedAt.getTime() !== agent.updatedAt.getTime()
  )
    staleSelection();
  const compression = {
    enabled: agent.config?.enableContextCompression ?? true,
    maxWindowToken: await getModelPropertyWithFallback<number | undefined>(
      route.model,
      'contextWindowTokens',
      route.provider,
    ),
  };
  return publicEstimate(estimate, route, compactionPoint(compression, messages));
}

/** Whether another turn or branch switch replaced the selected history. */
const movedSince = (before: Anchor, now: Anchor) =>
  now.head !== before.head ||
  now.historyThreadId !== before.historyThreadId ||
  now.inheritedBoundary !== before.inheritedBoundary ||
  now.sourceOnly !== before.sourceOnly ||
  now.generation !== before.generation ||
  now.revision !== before.revision;

export async function compactContext(
  db: LobeChatDatabase,
  caller: Scope,
  input: LoopCompactionInput,
  signal?: AbortSignal,
): Promise<LoopCompactionResult> {
  const { beforeMessageId: _before, ...query } = input;
  const anchor = await source(db, caller, query);
  if (anchor.active) staleSelection();
  // Renaming the topic or editing the agent does not change what was summarized.
  const recheck = async (reader: LobeChatDatabase) => {
    if (movedSince(anchor, await source(reader, caller, query))) staleSelection();
  };
  const applied =
    !!anchor.head &&
    (await compactBranch(
      db,
      caller,
      input,
      selectedBranch(db, caller, anchor, input.topicId),
      anchor.head,
      recheck,
      signal,
    ));
  return applied ? { applied } : { applied, reason: 'nothing_to_compact' };
}
