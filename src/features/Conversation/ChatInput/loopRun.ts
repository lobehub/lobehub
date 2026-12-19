import { nanoid } from 'nanoid';

import type { ChatStore } from '@/store/chat/store';

export const loopForTopic = (
  state: Pick<ChatStore, 'gatewayConnections'>,
  topicId?: string | null,
) => {
  if (!topicId) return;
  for (const connection of Object.values(state.gatewayConnections ?? {})) {
    const loop = connection.getLoop?.();
    if (loop?.topicId === topicId) return loop;
  }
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
