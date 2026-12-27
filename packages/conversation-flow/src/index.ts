// Main parse function
export { getActiveUserMessageIds, parse } from './parse';

// The conversation as a run reads it, independent of the branch the UI shows
export type { RunPosition } from './runHistory';
export { hasDetachedBranch, parseRunHistory } from './runHistory';

// Assistant group authored-content semantics
export type {
  AssistantGroupAnswerSegment,
  AssistantGroupBlockProjection,
  AssistantGroupSegment,
  AssistantGroupSemanticBlock,
  AssistantGroupWorkflowSegment,
  PartitionAssistantGroupOptions,
  PartitionedAssistantGroup,
  SplitAssistantGroupSegments,
} from './assistantGroupContent';
export {
  isAssistantGroupStatusText,
  partitionAssistantGroupBlocks,
  resolveAssistantGroupFinalContent,
  splitAssistantGroupFinalAnswer,
} from './assistantGroupContent';

// Topic Doctor - detect and repair message trees the reader cannot fully render
export type { RepairOp, TopicDiagnosis, TopicIssue, TopicIssueKind } from './doctor';
export { diagnoseTopic } from './doctor';

// Which `messages` row a node of a query list stands for when a `parentId` is written
export { isMessageGroupNode, toMessageRowId } from './messageRowId';

// Context Tree Types - for navigation and context understanding
export type {
  AssistantGroupNode,
  BranchNode,
  CompareNode,
  ContextNode,
  MessageNode,
  SignalCallbacksNode,
} from './types';

// Flat Message List Types - for virtual list rendering
export type { FlatMessage, FlatMessageExtra, FlatMessageRole } from './types';

// Shared Types
export type { ConversationTail, ConversationTailKind } from './tail';
export {
  findLatestWorkRootOperationId,
  getOperationFinalRootId,
  resolveConversationTail,
} from './tail';
export type {
  HelperMaps,
  IdNode,
  Message,
  MessageGroupMetadata,
  ParseOptions,
  ParseResult,
  ThreadScope,
} from './types';
