import { omitToolWorkRegistration } from '@lobechat/agent-runtime';
import {
  type AssistantContentBlock,
  ChatErrorType,
  type ChatMessageError,
  type MessageMetadata,
  ModelPerformanceSchema,
  ModelUsageSchema,
  type UIChatMessage,
} from '@lobechat/types';
import { isPlainRecord } from '@lobechat/utils/object';

/**
 * The `metadata` a share page renders. An ALLOWLIST on purpose: `metadata` also
 * carries what the run recorded for its owner (operation ids, the sender's
 * device, context replay with the system prompt), and a block added there later
 * must stay out of public shares until someone lists it here.
 */
const SHARED_METADATA_KEYS = new Set<string>([
  ...ModelPerformanceSchema.keyof().options,
  ...ModelUsageSchema.keyof().options,
  ...([
    'activeBranchIndex',
    'activeColumn',
    'agentCouncil',
    'agentDispatch',
    'agentSender',
    'botSender',
    'collapsed',
    'compare',
    'contextSelections',
    'finishType',
    'groupMemberAnchor',
    'inspectExpanded',
    'instruction',
    'interruptedMidStream',
    'isMultimodal',
    'isSupervisor',
    'mcpAppSource',
    'orchestrationRole',
    'pageSelections',
    'performance',
    'reactions',
    'scope',
    'signal',
    'steer',
    'subAgentCallback',
    'subAgentId',
    'taskCallback',
    'taskTitle',
    'toolExecutionTimeMs',
    'toolResultStop',
    'toolResultSuccess',
    'trigger',
    'usage',
    'usageEstimated',
  ] satisfies (keyof MessageMetadata)[]),
]);

const OPERATION_ID_KEY = /operationids?$/i;

/**
 * Drop every operation id field, at any depth. Ids also sit outside `metadata`:
 * on tool interventions, and in the free-form state each tool writes.
 */
const omitOperationIds = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map(omitOperationIds) as T;
  if (!isPlainRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !OPERATION_ID_KEY.test(key))
      .map(([key, nested]) => [key, omitOperationIds(nested)]),
  ) as T;
};

const projectMetadata = <T extends Record<string, any> | null | undefined>(
  metadata: T,
  messageId: string,
): T => {
  if (!metadata) return metadata;

  return {
    ...Object.fromEntries(
      Object.entries(metadata).filter(([key]) => SHARED_METADATA_KEYS.has(key)),
    ),
    // The page only tests that a round has this marker, to fold its edited files.
    // The message's own id keeps it set without naming the operation.
    ...(metadata.work && { work: { rootOperationId: messageId } }),
  } as unknown as T;
};

const projectError = (
  error: ChatMessageError | null | undefined,
): ChatMessageError | null | undefined => {
  if (!error) return error;

  const traceId = error.body?.traceId;

  return {
    ...(typeof traceId === 'string' ? { body: { traceId } } : {}),
    type: ChatErrorType.InternalServerError,
  };
};

const projectAssistantContentBlock = (block: AssistantContentBlock): AssistantContentBlock => ({
  ...block,
  council: block.council?.map(projectMessage),
  error: projectError(block.error),
  metadata: projectMetadata(block.metadata, block.id),
  tools: block.tools?.map((tool) => ({
    ...tool,
    result: tool.result ? { ...tool.result, error: undefined } : undefined,
  })),
});

const projectMessage = (message: UIChatMessage): UIChatMessage => ({
  ...omitToolWorkRegistration(message),
  children: message.children?.map(projectAssistantContentBlock),
  ...(message.columns && { columns: message.columns.map((column) => column.map(projectMessage)) }),
  compressedMessages: message.compressedMessages?.map(projectMessage),
  error: projectError(message.error),
  members: message.members?.map(projectMessage),
  metadata: projectMetadata(message.metadata, message.id),
  pluginError: undefined,
  tasks: message.tasks?.map(projectMessage),
});

/**
 * Preserve shared content while keeping what identifies the owner's runs
 * (diagnostics, operation ids, run records) out of the visitor's payload.
 */
export const projectSharedTopicMessages = (messages: UIChatMessage[]): UIChatMessage[] =>
  omitOperationIds(messages).map(projectMessage);
