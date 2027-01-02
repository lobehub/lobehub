import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { type DeferredSchema, ExecuteToolEventSchema } from '@lobechat/proto/agent-runtime/host';
import type { ToolResultSchema } from '@lobechat/proto/agent-runtime/signal';
import { withRepeatSignalState } from '@lobechat/types';

import type { McpInputRequest } from './question';
import type { MemberAnchor, ToolRowChanges } from './toolRow';
import type { ToolRunReply } from './toolRun';

/** `ToolResult.metadata_json`. */
export interface ToolReplyMetadata {
  aborted?: boolean;
  anchors?: MemberAnchor[];
  attempts?: number;
  cost?: number;
  deviceExecutionTime?: number;
  executionTime?: number;
  /** The result of a child. Its state is merged into what the row holds. */
  mergeState?: boolean;
  metadata?: Record<string, unknown>;
  resultBlocked?: boolean;
  /**
   * When the conversation was read, if `messages_json` is all of it and not only
   * what others added. Of several the newest counts.
   */
  wholeConversationAt?: number;
  workRegistration?: unknown;
}

/** `Deferred.request_json`. */
export interface DeferredRequest {
  anchors?: MemberAnchor[];
  /**
   * The tool still runs while the user is asked. Its answer ends the call as any
   * tool does, so the next model request also takes what the user sent meanwhile.
   */
  held?: true;
  metadata?: Record<string, unknown>;
  request?: McpInputRequest;
  state?: Record<string, unknown>;
}

/** Undefined for an object without content, so that only existing keys are sent. */
const filled = <T extends object>(value: T | undefined) =>
  value && Object.values(value).some((item) => item !== undefined) ? value : undefined;

const encode = (value: unknown) => (value == null ? '' : JSON.stringify(value));

export const acceptedEvent = () =>
  create(ExecuteToolEventSchema, { kind: { case: 'accepted', value: {} } });

export function resultEvent(
  dispatchId: string,
  startedAtMs: number,
  reply: Omit<ToolRunReply, 'row'> & { row?: ToolRowChanges },
  materialsPatch?: Record<string, unknown>,
) {
  const { aborted, attempts, cost, result, resultBlocked, row } = reply;
  const metadata: ToolReplyMetadata = {
    aborted,
    anchors: row?.anchors.length ? row.anchors : undefined,
    attempts,
    cost,
    deviceExecutionTime: result.deviceExecutionTime,
    executionTime: result.executionTime,
    metadata: filled(row?.metadata),
    resultBlocked: resultBlocked || undefined,
    workRegistration: result.workRegistration,
  };
  const value: MessageInitShape<typeof ToolResultSchema> = {
    content: result.content ?? '',
    dispatchId,
    errorJson: encode(result.error),
    finishedAtMs: BigInt(Date.now()),
    materialsPatchJson: encode(filled(materialsPatch)),
    metadataJson: encode(metadata),
    startedAtMs: BigInt(startedAtMs),
    stateJson: encode(withRepeatSignalState(result.state, result.repeatSignal)),
    stop: result.stop === true,
    success: result.success,
  };
  return create(ExecuteToolEventSchema, { kind: { case: 'result', value } });
}

export function deferredEvent({
  held,
  request,
  row,
  ...value
}: Omit<MessageInitShape<typeof DeferredSchema>, '$typeName' | 'requestJson'> & {
  held?: true;
  request?: McpInputRequest;
  row?: ToolRowChanges;
}) {
  const body: DeferredRequest = {
    anchors: row?.anchors.length ? row.anchors : undefined,
    held,
    metadata: filled(row?.metadata),
    request,
    // Windows ask for the question as long as this deadline is ahead.
    state: filled({
      ...row?.state,
      ...(request && { mcpElicitation: { deadline: request.deadlineMs, kind: request.kind } }),
    }),
  };
  return create(ExecuteToolEventSchema, {
    kind: { case: 'deferred', value: { ...value, requestJson: encode(filled(body)) } },
  });
}
