import { nanoid } from 'nanoid';

import type { PendingLoopAction } from '@/services/agentLoop';
import type { ChatStore } from '@/store/chat/store';

export const loopForTopic = (
  state: Pick<ChatStore, 'gatewayConnections'>,
  topicId?: string | null,
  threadId?: string | null,
) => {
  if (!topicId) return;
  for (const connection of Object.values(state.gatewayConnections ?? {})) {
    const loop = connection.getLoop?.();
    if (loop?.topicId === topicId && (loop.threadId ?? null) === (threadId ?? null)) return loop;
  }
};

// A settled decision can be made by another window. An action updated in place
// still belongs to the same operation and does not imply a handoff.
export const resolvedApprovals = (
  before: PendingLoopAction[] | undefined,
  after: PendingLoopAction[],
  active?: string,
) => {
  const remaining = new Set(after.map(({ action }) => action.actionId));
  const resolved = new Set<string>();
  for (const { action, operationId } of before ?? []) {
    if (
      operationId !== active &&
      action.status === 'pending' &&
      action.deadlineMs > Date.now() &&
      !remaining.has(action.actionId)
    )
      resolved.add(operationId);
  }
  return resolved;
};

type Subscription = NonNullable<ReturnType<typeof loopForTopic>>;
const pending = new WeakMap<Subscription, { key: string; commandId: string }>();

/** Preserve the identity if the user retries a draft after an uncertain response. */
export const sendLoopText = async (
  loop: Subscription,
  kind: 'followUp' | 'steer',
  text: string,
) => {
  const view = loop.getSnapshot();
  if (!view || view.scope !== 'owner') return false;
  const key = JSON.stringify([view.turnId, view.generation, kind, text]);
  const previous = pending.get(loop);
  const command = previous?.key === key ? previous : { commandId: nanoid(), key };
  pending.set(loop, command);
  await loop.client.command(view.turnId, {
    commandId: command.commandId,
    generation: view.generation,
    kind,
    text,
  });
  if (pending.get(loop) === command) pending.delete(loop);
  loop.refresh();
  return true;
};
