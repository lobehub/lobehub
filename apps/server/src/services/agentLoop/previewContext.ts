import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import { agentLoopBranches, agents, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { assertCanUseAgentRunConversation } from '@/server/routers/lambda/aiAgent/guards';

import { publicEstimate } from './contextSummary';
import { contextService } from './delivery';
import { loadSpine } from './history';
import { resolveRoute, version } from './plan';
import { revoked, type Scope, scopeKey, sha256 } from './state';
import { readThread } from './threadScope';

const name = z.string().min(1).max(256);
export const contextQuery = z
  .object({
    agentId: name,
    model: name,
    provider: name,
    topicId: name.optional(),
    threadId: name.optional(),
  })
  .strict()
  .refine((q) => !q.threadId || !!q.topicId);
type Query = z.infer<typeof contextQuery>;
const params = z.object({
  frequency_penalty: z.number().nullish(),
  max_tokens: z.number().nullish(),
  presence_penalty: z.number().nullish(),
  temperature: z.number().nullish(),
  top_p: z.number().nullish(),
});

// A preview can precede the very first operation. Authorize through the
// agent and selected topic rather than creating a provisional operation.
async function source(db: LobeChatDatabase, caller: Scope, { agentId, topicId, threadId }: Query) {
  const { userId, workspaceId } = caller;
  await assertCanUseWorkspaceAgent({ db, userId, workspaceId, agentId });
  const [agent] = await db
    .select({
      config: agents.chatConfig,
      role: agents.systemRole,
      options: agents.params,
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
    if (agent.config?.newTopicHarness !== 'go-v1') revoked();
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
  const [branch] = await db
    .select({
      historyRev: agentLoopBranches.historyRev,
      generation: agentLoopBranches.generation,
      active: agentLoopBranches.activeTurnId,
    })
    .from(agentLoopBranches)
    .where(
      and(
        eq(agentLoopBranches.scopeKey, scopeKey(caller)),
        eq(agentLoopBranches.topicId, topicId),
        eq(agentLoopBranches.branch, threadId ?? 'main'),
      ),
    );
  const messages = new MessageModel(db, userId, workspaceId ?? undefined);
  const selection = { topicId, threadId };
  const head =
    (await messages.getLatestSpineMessageId(selection)) ??
    (await messages.getLatestNonToolMessageId(selection));
  const inherited =
    !head && thread && ['continuation', 'standalone'].includes(thread.type) ? thread : undefined;
  return {
    agent,
    revision: branch?.historyRev ?? 0,
    generation: Math.max(1, branch?.generation ?? 1),
    active: branch?.active,
    topicUpdated: topic.updatedAt,
    head: head ?? inherited?.source ?? undefined,
    historyThreadId: inherited ? inherited.parent : threadId,
    sourceOnly: inherited?.type === 'standalone',
  };
}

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
  const route = await resolveRoute(
    db,
    caller,
    input.provider,
    input.model,
    JSON.stringify(params.parse(agent.options ?? {})),
  );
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
      ? await loadSpine(
          {
            db,
            sourceOnly: anchor.sourceOnly,
            row: {
              topicId: input.topicId,
              threadId: anchor.historyThreadId,
              userId: caller.userId,
              workspaceId: caller.workspaceId ?? null,
            },
            state: {
              historyCount: agent.config?.enableHistoryCount
                ? agent.config.historyCount
                : undefined,
            },
          },
          plan,
          head,
        )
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
    current.head !== head ||
    current.historyThreadId !== anchor.historyThreadId ||
    current.sourceOnly !== anchor.sourceOnly ||
    current.active !== active ||
    current.generation !== generation ||
    current.revision !== revision ||
    current.topicUpdated?.getTime() !== anchor.topicUpdated?.getTime() ||
    current.agent.updatedAt.getTime() !== agent.updatedAt.getTime()
  )
    throw new ConnectError('Context changed, refresh the preview', Code.Aborted);
  return publicEstimate(estimate, route);
}
