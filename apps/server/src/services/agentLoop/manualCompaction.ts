import { Code, ConnectError } from '@connectrpc/connect';
import type { LoopCompactionInput } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { agentLoopBranches, messagePlugins, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { ModelMessage } from '@/server/modules/AgentLoop/proto/loop_pb';
import type { ContextEstimate } from '@/server/modules/AgentLoop/proto/plan_pb';

import { selectionVersion } from './spineRows';
import { type Scope, scopeKey } from './state';

export function staleSelection(): never {
  throw new ConnectError('Context changed, refresh the preview', Code.Aborted);
}

// Only the server chooses a boundary. Preserve the latest request and its
// response, including every result in a parallel exchange. A retry can ask
// to preserve an earlier request as well, never to cross the current one.
export function compactThrough(history: ModelMessage[], beforeMessageId?: string) {
  let cut = history.findLastIndex((m) => m.role === 'user' && !m.name);
  if (beforeMessageId) {
    const requested = history.findIndex(
      (m) => m.id === beforeMessageId && m.role === 'user' && !m.name,
    );
    if (requested < 0) staleSelection();
    cut = Math.min(cut, requested);
  }
  // A history limit can hide the user message. Keep the latest exchange.
  if (cut < 0) cut = history.length - 1;
  while (cut > 0 && history[cut]?.role === 'tool') cut--;
  return cut > 0 ? history[cut - 1]?.id : undefined;
}

// A mixed-version deployment must explicitly acknowledge the field. No
// receipt means an old coordinator ignored it, never a successful reduction.
export function checkSelection(
  history: ModelMessage[],
  through: string,
  estimate: ContextEstimate,
) {
  const receipt = estimate.manualCompaction;
  if (!receipt)
    throw new ConnectError('Manual compaction requires a newer worker', Code.FailedPrecondition);
  if (!receipt.messageCount) return;
  const first = history.findIndex((m) => m.id === receipt.firstMessageId);
  const last = history.findIndex((m) => m.id === receipt.lastMessageId);
  const end = history.findIndex((m) => m.id === through);
  if (
    first < 0 ||
    last < first ||
    end < last ||
    receipt.messageCount > last - first + 1 ||
    receipt.beforeTokens <= receipt.afterTokens ||
    receipt.afterTokens !== estimate.input
  ) {
    throw new ConnectError('Mismatched compaction range', Code.FailedPrecondition);
  }
}

export async function saveSelection(
  db: LobeChatDatabase,
  caller: Scope,
  input: LoopCompactionInput,
  through: string,
  versions: Map<string, string>,
  recheck: (db: LobeChatDatabase) => Promise<void>,
) {
  const { topicId, threadId } = input;
  const scope = scopeKey(caller),
    branch = threadId ?? 'main';
  // Remote projection and object retrieval have already finished. Serialize
  // against branch reservation, check permissions and lock only selected rows.
  await db.transaction(async (tx) => {
    const [topic] = await tx
      .select({ id: topics.id })
      .from(topics)
      .where(eq(topics.id, topicId))
      .for('update');
    if (!topic) staleSelection();
    await tx
      .insert(agentLoopBranches)
      .values({ scopeKey: scope, branch, topicId })
      .onConflictDoNothing();
    const [row] = await tx
      .select({ id: agentLoopBranches.id, active: agentLoopBranches.activeTurnId })
      .from(agentLoopBranches)
      .where(
        and(
          eq(agentLoopBranches.topicId, topicId),
          eq(agentLoopBranches.scopeKey, scope),
          eq(agentLoopBranches.branch, branch),
        ),
      )
      .for('update');
    if (!row || row.active) staleSelection();
    await recheck(tx as unknown as LobeChatDatabase);
    const selected = await tx
      .select({ id: messages.id, version: selectionVersion })
      .from(messages)
      .leftJoin(messagePlugins, eq(messages.id, messagePlugins.id))
      .where(
        and(
          eq(messages.topicId, topicId),
          sql`${messages.id} = ANY(${sql.param([...versions.keys()])}::text[])`,
        ),
      )
      .orderBy(messages.id)
      .for('share', { of: messages });
    if (
      !versions.size ||
      selected.length !== versions.size ||
      selected.some((m) => versions.get(m.id) !== m.version)
    )
      staleSelection();
    await tx
      .update(agentLoopBranches)
      .set({ manualCompactThrough: through })
      .where(eq(agentLoopBranches.id, row.id));
  });
}
