import { type Cost, type Usage, UsageCounter } from '@lobechat/agent-runtime';

import { builtinEvidence } from '@/database/models/agentTurn/toolRequests';
import { registerWorkFromIntent } from '@/server/modules/AgentRuntime/executorHelpers';
import { resolveRunWorkAccessScope } from '@/server/services/workRegistration/shareWorkScope';

import type { summarizeAttempts } from './attempts';
import type { LockedTurn } from './state';

type Card = { id: string; toolCallId: string };

/** Only host-produced intents can create Works. The worker may reference
 * a receipt repeatedly, but only the original call anchors its version. */
export async function registerBuiltinWorks(
  turn: LockedTurn,
  cards: Map<string, Card>,
  evidence?: Awaited<ReturnType<typeof summarizeAttempts>>,
) {
  const { row, db, state } = turn;
  if (!cards.size || state.accessRevoked || !row.topicId) return;
  const accessScope = resolveRunWorkAccessScope({
    shareVisitor: state.agentShare,
    topicId: row.topicId,
  });
  if (accessScope === null) return;
  const intents = await builtinEvidence(db, row, row.id, 'work');
  if (!intents.length) return;
  // Advance the measured prefix once, even for many versions. A document
  // created by run 1 must not inherit the token cost of run 2's answer.
  const attempts = Array.from(evidence?.attempts.values() ?? []).sort(
    (a, b) => a.iterationNo - b.iterationNo,
  );
  let cursor = 0;
  let cumulative: { cost?: Cost; usage?: Usage } = {};
  intents.sort((a, b) => a.data.iterationNo - b.data.iterationNo);
  for (const { data, actionId } of intents) {
    const card = cards.get(actionId);
    if (!card || card.toolCallId !== data.callId) continue;
    while (cursor < attempts.length && attempts[cursor].iterationNo <= data.iterationNo) {
      const attempt = attempts[cursor++];
      if (attempt.usage)
        cumulative = UsageCounter.accumulateLLM({
          ...cumulative,
          model: attempt.model,
          provider: attempt.provider,
          modelUsage: attempt.usage,
        });
    }
    await registerWorkFromIntent({
      accessScope,
      agentId: row.agentId,
      intent: data.intent,
      rootOperationId: state.child?.parentTurn ?? row.id,
      serverDB: db,
      sourceMessageId: card.id,
      sourceToolCallId: data.callId,
      sourceToolIdentifier: data.identifier,
      sourceToolName: data.apiName,
      state: cumulative,
      threadId: row.threadId,
      topicId: row.topicId,
      userId: row.userId,
      workspaceId: row.workspaceId ?? undefined,
    });
  }
}
