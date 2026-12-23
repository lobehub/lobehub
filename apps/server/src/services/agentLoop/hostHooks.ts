import { Code, ConnectError } from '@connectrpc/connect';
import { RequestTrigger, serializedAgentHookSchema } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { reportLoopWebhookToChannel } from '@/business/server/agent-run/loopDelivery';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import {
  type AgentHook,
  type AgentHookEvent,
  HookDispatcher,
  hookDispatcher,
} from '@/server/services/agentRuntime/hooks';
import { getServerHooks } from '@/server/services/agentRuntime/hooks/serverHooks';
import { isQueueAgentRuntimeEnabled } from '@/server/services/queue/impls';

import { readLaunch } from './planProjection';
import { revoked } from './state';
import { readTurn } from './transaction';
import { currentWebhook } from './webhook';

const envelope = z.object({
  hooks: z.array(serializedAgentHookSchema),
  turnId: z.string(),
  version: z.literal(1),
});

/** Keep operational URLs, templates and delivery credentials out of Plan,
 * trace, operation metadata, and the wake/commit protocol. Bind ciphertext to
 * the turn so swapping two valid envelopes cannot redirect a completion. */
export async function sealHostHooks(turnId: string, hooks?: AgentHook[]) {
  if (!hooks?.length) return;
  const validator = new HookDispatcher();
  validator.register(turnId, hooks);
  const serial = validator.getSerializedHooks(turnId);
  if (!serial || serial.length !== hooks.length)
    throw new Error('Agent callbacks must have a durable webhook');
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  return vault.encrypt(JSON.stringify(envelope.parse({ turnId, version: 1, hooks: serial })));
}

export async function openHostHooks(turnId: string, sealed: string) {
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  const { wasAuthentic, plaintext } = await vault.decrypt(sealed);
  if (!wasAuthentic || !plaintext) revoked();
  const decoded = envelope.parse(JSON.parse(plaintext));
  if (decoded.turnId !== turnId) revoked();
  return decoded.hooks;
}

export async function readHostHooks(db: LobeChatDatabase, turnId: string) {
  const stored = { sealed: (await readLaunch(db, turnId)).hostContext };
  if (!stored?.sealed) revoked();
  return openHostHooks(turnId, stored.sealed);
}

export function registerLocalHooks(turnId: string, hooks?: AgentHook[]) {
  if (hooks?.length && !isQueueAgentRuntimeEnabled() && !hookDispatcher.hasHooks(turnId))
    hookDispatcher.register(turnId, hooks);
}

export const hasServerHook = (type: AgentHook['type']) =>
  getServerHooks().some((hook) => hook.type === type);

export async function notifyStep(db: LobeChatDatabase, hasHooks: boolean, event: AgentHookEvent) {
  if (!hasHooks && !hasServerHook('afterStep')) return;
  const hooks = hasHooks ? await readHostHooks(db, event.operationId) : undefined;
  await hookDispatcher.dispatch(event.operationId, 'afterStep', event, hooks);
}

/** A terminal callback is a durable outbox effect. The committed history
 * projection supplies the result. Retries neither re-run the model nor
 * serialize the entire conversation into an auxiliary webhook payload. */
export async function deliverCompletion(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
) {
  const { state, row } = await readTurn(db, deployment, turnId);
  if (state.phase !== 'committed') revoked();
  // The conversation was deleted together with whatever waited for it.
  if (!row.agentId || !row.topicId) return;
  if (state.webhookWake?.channel && row.status === 'done') {
    const source = await currentWebhook(
      db,
      { ...row, agentId: row.agentId },
      state.webhookWake,
      'report',
    );
    if (source?.config.delivery)
      await reportLoopWebhookToChannel(db, {
        operationId: row.id,
        webhookId: source.id,
        expected: {
          agentId: row.agentId,
          userId: row.userId,
          workspaceId: row.workspaceId,
          delivery: source.config.delivery,
          trigger: source.kind === 'mcp_events' ? RequestTrigger.McpEvent : RequestTrigger.Webhook,
        },
      });
  }
  const hooks = state.hasHooks
    ? await readHostHooks(db, turnId).catch((error) => {
        // The sealed copy is lost with the execution namespace. Other listeners
        // still need to hear about the end.
        if (
          state.commitId !== 'execution-missing' ||
          !(error instanceof ConnectError) ||
          error.code !== Code.FailedPrecondition
        )
          throw error;
        console.error('[AgentLoop] Completion callbacks were lost', { turnId });
        return undefined;
      })
    : undefined;
  const [final] = await db
    .select({
      content: messages.content,
      llmCalls: agentOperations.llmCalls,
      toolCalls: agentOperations.toolCalls,
      totalCost: agentOperations.totalCost,
      totalTokens: agentOperations.totalTokens,
      steps: agentOperations.stepCount,
    })
    .from(agentOperations)
    .leftJoin(
      messages,
      and(
        eq(messages.id, state.tailMessageId ?? state.assistantMessageId),
        eq(messages.topicId, row.topicId),
        eq(messages.role, 'assistant'),
        notTrashed(messages.isDeleted),
      ),
    )
    .where(eq(agentOperations.id, turnId));
  if (!final) revoked();
  await hookDispatcher.dispatch(
    turnId,
    'onComplete',
    {
      agentId: row.agentId,
      operationId: row.id,
      userId: row.userId,
      topicId: row.topicId,
      status: row.status,
      reason:
        row.status === 'done' &&
        state.finishReason &&
        ['max_steps', 'cost_limit'].includes(state.finishReason)
          ? state.finishReason
          : row.status,
      errorMessage: row.status === 'error' ? 'Agent execution failed' : undefined,
      lastAssistantContent: final.content ?? undefined,
      llmCalls: final.llmCalls ?? undefined,
      duration: row.processingTimeMs ?? undefined,
      elapsedMs: row.processingTimeMs ?? undefined,
      totalTokens: final.totalTokens ?? undefined,
      cost: final.totalCost ?? undefined,
      totalCost: final.totalCost ?? undefined,
      toolCalls: final.toolCalls ?? undefined,
      steps: final.steps ?? undefined,
      totalSteps: final.steps ?? undefined,
    },
    hooks,
  );
  hookDispatcher.unregister(turnId);
}
