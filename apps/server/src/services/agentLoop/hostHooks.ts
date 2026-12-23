import { Code, ConnectError } from '@connectrpc/connect';
import { RequestTrigger, serializedAgentHookSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { reportLoopWebhookToChannel } from '@/business/server/agent-run/loopDelivery';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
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

import { buildLifecycleEvent } from '../agentRuntime/CompletionLifecycle/lifecycleEvent';
import { extractTextFromMessage } from '../agentRuntime/CompletionLifecycle/messageContent';
import { readAnswer, runCompletionEffects, step } from './completionEffects';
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
  const turn = await readTurn(db, deployment, turnId);
  const { state, row } = turn;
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
      completionReason: agentOperations.completionReason,
      cost: agentOperations.cost,
      error: agentOperations.error,
      parentOperationId: agentOperations.parentOperationId,
      usage: agentOperations.usage,
      llmCalls: agentOperations.llmCalls,
      toolCalls: agentOperations.toolCalls,
      totalCost: agentOperations.totalCost,
      totalTokens: agentOperations.totalTokens,
      steps: agentOperations.stepCount,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, turnId));
  if (!final) revoked();
  const answer = await readAnswer(turn);
  const reason = final.completionReason ?? row.status;
  const { event } = buildLifecycleEvent(
    row.userId,
    turnId,
    {
      cost: final.cost,
      error: final.error,
      messages: [
        {
          content: extractTextFromMessage(answer),
          id: answer?.id,
          role: 'assistant' as const,
        },
      ],
      origin: { agentId: row.agentId, topicId: row.topicId, userId: row.userId },
      status: row.status,
    },
    reason,
  );
  Object.assign(event, {
    cost: final.totalCost ?? undefined,
    duration: row.processingTimeMs ?? undefined,
    elapsedMs: row.processingTimeMs ?? undefined,
    errorMessage: row.status === 'error' ? event.errorMessage : undefined,
    finalState: undefined,
    llmCalls: final.llmCalls ?? undefined,
    steps: final.steps ?? undefined,
    toolCalls: final.toolCalls ?? undefined,
    totalCost: final.totalCost ?? undefined,
    totalSteps: final.steps ?? undefined,
    totalTokens: final.totalTokens ?? undefined,
  });
  await hookDispatcher.dispatch(turnId, 'onComplete', event, hooks);
  await runCompletionEffects(turn, { ...final, answerId: answer?.id }, reason, event);
  if (reason === 'error')
    await step(turnId, 'onError', () => hookDispatcher.dispatch(turnId, 'onError', event, hooks));
  hookDispatcher.unregister(turnId);
}
