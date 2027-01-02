import type { AgentSteerCapability, UIChatMessage } from '@lobechat/types';

import { isGoOperation } from '@/helpers/topicHarness';
import type { Operation, OperationMetadata } from '@/store/chat/slices/operation/types';

import { resolveInitialRunSteerMetadata } from './steerCapability';

/**
 * Builds the metadata a local operation mirroring a top-level Gateway run starts with.
 *
 * Use when:
 * - Starting the `execServerAgentRuntime` op for a freshly dispatched or a reconnected run.
 *
 * Expects:
 * - `operationId` is the server-side run id. Human-intervention flows (approve / reject /
 *   reject_continue) read it back as `serverOperationId` to call the server without an
 *   out-of-band lookup.
 * - `heteroType` is the server's producer discriminator: an external CLI type, `null` for the
 *   native runtime, `undefined` when an older server or topic marker omitted it.
 *
 * Returns:
 * - The run identity and initial steer capability fields of the op's metadata; QueueTray and
 *   `selectQueueView` read them from millisecond 0 without waiting for the first `stream_start`.
 */
export const gatewayRunOperationMetadata = ({
  agentSteerCapability,
  heteroType,
  liveSteer,
  operationId,
  rememberedLiveSteer,
}: {
  agentSteerCapability?: AgentSteerCapability;
  heteroType?: string | null;
  liveSteer?: boolean;
  operationId: string;
  rememberedLiveSteer?: boolean;
}): Pick<
  OperationMetadata,
  'heteroType' | 'liveSteer' | 'serverOperationId' | 'steerUnsupported'
> => ({
  heteroType,
  ...resolveInitialRunSteerMetadata({
    agentSteerCapability,
    heteroType,
    liveSteer,
    rememberedLiveSteer,
  }),
  serverOperationId: operationId,
});

/**
 * Whether an op mirrors a Go turn on a thread.
 *
 * Use when:
 * - Judging a run by what its topic row says. Such a turn never touches the row: it is marked on
 *   the thread, and its own subscription finds out when it is over.
 */
export const isIndependentThreadRun = ({ context, metadata }: Operation): boolean =>
  !!context.threadId && isGoOperation(metadata.serverOperationId);

/**
 * Whether a hub `op_lifecycle` notice reports the end of a run the user stopped in this tab.
 *
 * Use when:
 * - Deciding whether such a notice should refetch the conversation. It is forwarded
 *   asynchronously and can land after the run's socket closed on the terminal frame, yet before
 *   the server's in-flight step persisted the partial reply: a refetch then replaces the
 *   streamed text with the step's empty placeholder, which the terminal handler kept on purpose.
 *
 * Returns:
 * - `true` for an `interrupted` notice whose run a cancelled local `execServerAgentRuntime` op
 *   mirrors.
 */
export const isLocalStopNotice = (
  operations: Record<string, Operation> | undefined,
  notice: { operationId: string; status: string },
): boolean =>
  notice.status === 'interrupted' &&
  Object.values(operations ?? {}).some(
    (op) =>
      op.type === 'execServerAgentRuntime' &&
      op.status === 'cancelled' &&
      op.metadata.serverOperationId === notice.operationId,
  );

/** When the run began that a window reconnects to. */
export const resolveRunStartTime = (
  messagesMap: Record<string, UIChatMessage[]>,
  assistantMessageId: string,
  startedAt?: string,
): number | undefined => {
  // The message lookup races this reconnect's SWR against the messages-list
  // fetch, so on a cold boot `messagesMap` can still be empty — the marker
  // stamp is what keeps the anchor correct in exactly that case.
  const markerStartedAt = startedAt ? Date.parse(startedAt) : Number.NaN;
  const assistantMessage = Object.values(messagesMap)
    .flat()
    .find((m) => m.id === assistantMessageId);

  // `createdAt` is typed as a number but, after a DB rehydrate, it can arrive
  // as a Date / ISO string (the message service casts rows `as unknown` without
  // converting). Normalize to epoch ms here so the elapsed-time math stays a
  // number — passing a string/Invalid Date straight through makes
  // `Date.now() - startTime` resolve to NaN and renders as "NaN:NaN".
  const assistantMessageStart = assistantMessage?.createdAt
    ? new Date(assistantMessage.createdAt).getTime()
    : Number.NaN;

  return [markerStartedAt, assistantMessageStart].find(Number.isFinite);
};
