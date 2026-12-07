import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { PipelineContext, ProcessorOptions } from '../types';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    finalMessageCount?: number;
    historyTruncated?: number;
  }
}

const log = debug('context-engine:processor:HistoryTruncateProcessor');

export interface HistoryTruncateConfig {
  /** Whether to enable history count limit */
  enableHistoryCount?: boolean;
  /** Maximum number of historical messages to keep */
  historyCount?: number;
}

/**
 * Helper interface for message with minimal required fields
 */
interface MinimalMessage {
  agentId?: string | 'supervisor';
  createdAt?: Date | number | string;
  id: string;
  metadata?: {
    activeBranchIndex?: number;
    agentCouncil?: boolean;
    compare?: boolean;
    signal?: {
      type?: string;
      [key: string]: any;
    };
    [key: string]: any;
  } | null;
  parentId?: string | null;
  role: string;
  threadId?: string | null;
  tool_call_id?: string;
  tools?: Array<{ id: string; result_msg_id?: string; [key: string]: any }>;
}

const toTime = (value: Date | number | string | undefined): number => {
  if (value === undefined) return 0;
  if (typeof value === 'number') return value;
  return new Date(value).getTime() || 0;
};

/** `tool-stdout` / `tool-callback` reactive turns do not compete in main-chain branch resolution. */
const isCallbackSignalTurn = (msg: MinimalMessage): boolean => {
  if (msg.role !== 'assistant' || (msg.tools && msg.tools.length > 0)) return false;
  const signalType = msg.metadata?.signal?.type;
  return signalType === 'tool-stdout' || signalType === 'tool-callback';
};

/** Wake-up turns from finished background tasks join the main chain without competing as branches. */
const isWakeUpTurn = (msg: MinimalMessage): boolean => {
  if (msg.role !== 'assistant') return false;
  const signal = msg.metadata?.signal;
  return !!signal && (!!msg.tools?.length || signal.type === 'task-completion');
};

/**
 * Resolve tool messages belonging to an assistant message.
 * Mirrors `MessageCollector.collectToolMessages`:
 * 1. Explicit `tool.result_msg_id` pointing at a tool row
 * 2. Direct child of `assistant.id` matching `role === 'tool' && tool_call_id === tool.id`
 * 3. Direct `messageMap.get(tool.id)` fallback for callers storing the tool row ID in `tool.id`
 */
const resolveToolMessages = (
  assistant: MinimalMessage,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
): MinimalMessage[] => {
  const tools = assistant.tools || [];
  if (tools.length === 0) return [];

  const childTools = (childrenMap.get(assistant.id) || [])
    .map((id) => messageMap.get(id))
    .filter((msg): msg is MinimalMessage => msg?.role === 'tool');

  const resolved: MinimalMessage[] = [];
  const seen = new Set<string>();

  for (const tool of tools) {
    let toolMsg: MinimalMessage | undefined;

    if (tool.result_msg_id) {
      const explicit = messageMap.get(tool.result_msg_id);
      if (explicit?.role === 'tool') toolMsg = explicit;
    }

    if (!toolMsg) {
      toolMsg = childTools.find((m) => m.tool_call_id === tool.id);
    }

    if (!toolMsg) {
      const direct = messageMap.get(tool.id);
      if (direct?.role === 'tool') toolMsg = direct;
    }

    if (toolMsg && !seen.has(toolMsg.id)) {
      seen.add(toolMsg.id);
      resolved.push(toolMsg);
    }
  }

  return resolved;
};

/**
 * Build helper maps for message relationships
 */
const buildMessageMaps = (messages: MinimalMessage[]) => {
  const messageMap = new Map<string, MinimalMessage>();
  const childrenMap = new Map<string, string[]>();
  const positionMap = new Map<string, number>();

  // Build messageMap and positionMap
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    messageMap.set(msg.id, msg);
    positionMap.set(msg.id, i);
  }

  // Build childrenMap
  for (const msg of messages) {
    if (msg.parentId) {
      const parentChildren = childrenMap.get(msg.parentId) || [];
      parentChildren.push(msg.id);
      childrenMap.set(msg.parentId, parentChildren);
    }
  }

  return { childrenMap, messageMap, positionMap };
};

/**
 * Canonical non-tool child order used by persisted `metadata.activeBranchIndex`.
 * Mirrors `BranchResolver.getMetadataBranchIds`.
 */
const getMetadataBranchIds = (
  childIds: string[],
  messageMap: Map<string, MinimalMessage>,
): string[] => childIds.filter((id) => messageMap.get(id)?.role !== 'tool');

/**
 * Find the candidate branch containing the newest persisted user descendant.
 * Mirrors `BranchResolver.findBranchContainingLatestUser`.
 */
const findBranchContainingLatestUser = (
  branchIds: string[],
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
): string | undefined => {
  let latestTimestamp = Number.NEGATIVE_INFINITY;
  let latestPosition = -1;
  let selectedBranchId: string | undefined;

  for (const branchId of branchIds) {
    const pendingIds = [branchId];
    const visitedIds = new Set<string>();

    while (pendingIds.length > 0) {
      const messageId = pendingIds.pop()!;
      if (visitedIds.has(messageId)) continue;
      visitedIds.add(messageId);

      const descendant = messageMap.get(messageId);
      if (descendant?.threadId) continue;

      if (descendant?.role === 'user') {
        const timestamp = toTime(descendant.createdAt);
        const pos = positionMap.get(messageId) ?? -1;
        if (
          timestamp > latestTimestamp ||
          (timestamp === latestTimestamp && pos > latestPosition)
        ) {
          latestTimestamp = timestamp;
          latestPosition = pos;
          selectedBranchId = branchId;
        }
      }

      const children = childrenMap.get(messageId);
      if (children) pendingIds.push(...children);
    }
  }

  return selectedBranchId;
};

/**
 * Select the active branch ID for a parent message.
 * Mirrors `BranchResolver.getActiveBranchIdFromMetadata`.
 */
const resolveActiveBranchId = (
  parentMsg: MinimalMessage,
  childIds: string[],
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
  metadataBranchIds: string[] = childIds,
): string | undefined => {
  // Priority 1: explicit metadata.activeBranchIndex
  const activeBranchIndex = parentMsg.metadata?.activeBranchIndex;
  if (typeof activeBranchIndex === 'number' && activeBranchIndex >= 0) {
    if (activeBranchIndex < metadataBranchIds.length) {
      return metadataBranchIds[activeBranchIndex];
    }
    // Optimistic update: index === metadataBranchIds.length means branch is being created
    if (activeBranchIndex === metadataBranchIds.length) {
      return undefined;
    }
  }

  if (childIds.length === 1) return childIds[0];

  // Priority 2: branch containing the latest user turn
  const latestUserBranchId = findBranchContainingLatestUser(
    childIds,
    messageMap,
    childrenMap,
    positionMap,
  );
  if (latestUserBranchId) return latestUserBranchId;

  // Priority 3: infer from which child has descendants
  for (const childId of childIds) {
    const descendants = childrenMap.get(childId);
    if (descendants && descendants.length > 0) {
      return childId;
    }
  }

  // Default to first child
  return childIds[0];
};

/**
 * Pick the active continuation among same-step candidates (sorted by creation order).
 * Mirrors `MessageCollector.resolveActiveContinuationId`.
 */
const resolveActiveContinuationId = (
  sortedCandidates: MinimalMessage[],
  branchOwner: MinimalMessage,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
): string | undefined => {
  if (sortedCandidates.length === 0) return undefined;

  let candidates = sortedCandidates;
  if (candidates.length > 1) {
    const directChildIds = childrenMap.get(branchOwner.id) ?? [];
    const directChildIdSet = new Set(directChildIds);
    const candidateBranchIds = new Set(
      candidates
        .map((candidate) =>
          candidate.parentId === branchOwner.id ? candidate.id : candidate.parentId,
        )
        .filter((id): id is string => Boolean(id && directChildIdSet.has(id))),
    );

    if (candidateBranchIds.size > 1) {
      const orderedCandidateBranchIds = directChildIds.filter((id) => candidateBranchIds.has(id));
      const activeBranchId = resolveActiveBranchId(
        branchOwner,
        orderedCandidateBranchIds,
        messageMap,
        childrenMap,
        positionMap,
        getMetadataBranchIds(directChildIds, messageMap),
      );
      if (!activeBranchId) return undefined;

      candidates = candidates.filter(
        (candidate) => candidate.id === activeBranchId || candidate.parentId === activeBranchId,
      );
      if (candidates.length === 0) return undefined;
    }
  }

  const earliest = candidates[0];
  const parentId = earliest.parentId;
  if (!parentId) return earliest.id;

  const eligibleIds = new Set(candidates.map((m) => m.id));
  const directSiblingIds = childrenMap.get(parentId) ?? [];
  const siblingIds = directSiblingIds.filter((id) => eligibleIds.has(id));
  if (siblingIds.length <= 1) return earliest.id;

  const parentMsg = messageMap.get(parentId);
  if (!parentMsg) return earliest.id;

  return resolveActiveBranchId(
    parentMsg,
    siblingIds,
    messageMap,
    childrenMap,
    positionMap,
    getMetadataBranchIds(directSiblingIds, messageMap),
  );
};

/**
 * Mark an unselected branch root and its entire descendant subtree as excluded
 * so inactive branches do not leak into history counts or become standalone units.
 */
const markSubtreeExcluded = (
  rootId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  collected: Set<string>,
  excluded: Set<string>,
): void => {
  const stack = [rootId];

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (collected.has(id) || excluded.has(id)) continue;

    excluded.add(id);

    const children = childrenMap.get(id);
    if (children) {
      for (const childId of children) {
        if (!collected.has(childId) && !excluded.has(childId)) {
          stack.push(childId);
        }
      }
    }

    const msg = messageMap.get(id);
    if (msg?.role === 'assistant' && msg.tools && msg.tools.length > 0) {
      for (const toolMsg of resolveToolMessages(msg, messageMap, childrenMap)) {
        if (!collected.has(toolMsg.id) && !excluded.has(toolMsg.id)) {
          stack.push(toolMsg.id);
        }
      }
    }
  }
};

/**
 * Collect an AgentCouncil tool row along with its member replies (and any tool chains
 * they initiated). Supports both legacy tool-parented members and modern server-runtime
 * assistant-parented members (siblings of the council tool under `initiatorAssistantId`).
 */
const collectAgentCouncilMembers = (
  councilToolId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
  collected: Set<string>,
  excluded: Set<string>,
  initiatorAssistantId?: string,
): void => {
  collected.add(councilToolId);

  const collectMember = (memberId: string) => {
    if (collected.has(memberId) || excluded.has(memberId)) return;
    const member = messageMap.get(memberId);
    if (member?.role === 'assistant' && member.tools && member.tools.length > 0) {
      collectAssistantGroupIds(memberId, messageMap, childrenMap, positionMap, collected, excluded);
    } else {
      collected.add(memberId);
    }
  };

  const toolChildren = childrenMap.get(councilToolId) || [];
  const hasLegacyAssistantMembers = toolChildren.some(
    (id) => messageMap.get(id)?.role === 'assistant',
  );

  // Collect legacy council members and/or server-runtime barrier anchors under the tool row
  for (const childId of toolChildren) {
    collectMember(childId);
  }

  // New server shape: council members are assistant siblings of the council tool under the initiator
  if (!hasLegacyAssistantMembers && initiatorAssistantId) {
    const assistantSiblings = (childrenMap.get(initiatorAssistantId) || []).filter((id) => {
      if (collected.has(id) || excluded.has(id)) return false;
      return messageMap.get(id)?.role === 'assistant';
    });
    if (assistantSiblings.length > 1) {
      for (const memberId of assistantSiblings) {
        collectMember(memberId);
      }
    }
  }
};

/**
 * Collect all message IDs in an AssistantGroup chain
 * Follows the same logic as MessageCollector.collectAssistantChain
 */
const collectAssistantGroupIds = (
  assistantId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
  collected: Set<string>,
  excluded: Set<string>,
  groupAgentId?: string | 'supervisor',
): void => {
  if (collected.has(assistantId) || excluded.has(assistantId)) return;

  const assistant = messageMap.get(assistantId);
  if (!assistant || assistant.role !== 'assistant') return;

  // Mark assistant as collected
  collected.add(assistantId);

  // Preserve the agentId from the first assistant in chain
  const ownerAgentId = groupAgentId === undefined ? assistant.agentId : groupAgentId;

  // Collect tool messages
  const toolMessages = resolveToolMessages(assistant, messageMap, childrenMap);
  for (const toolMsg of toolMessages) {
    collected.add(toolMsg.id);
  }

  // Fan-out guard: expand AgentCouncil members in-group (matching FlatListBuilder's in-bubble council)
  // and stop linear continuation if any tool hosts an AgentCouncil or multiple async tasks.
  let hasFanOut = false;
  for (const toolMsg of toolMessages) {
    if (toolMsg.metadata?.agentCouncil === true) {
      hasFanOut = true;
      collectAgentCouncilMembers(
        toolMsg.id,
        messageMap,
        childrenMap,
        positionMap,
        collected,
        excluded,
        assistantId,
      );
      continue;
    }

    const toolChildren = childrenMap.get(toolMsg.id) || [];
    const taskChildren = toolChildren.filter((cid) => messageMap.get(cid)?.role === 'task');
    if (taskChildren.length > 1) {
      hasFanOut = true;
    }
  }
  if (hasFanOut) return;

  // Gather both tool-anchored (legacy) and assistant-anchored (modern) same-agent continuations
  const candidateParentIds = new Set<string>([assistantId]);
  for (const toolMsg of toolMessages) {
    candidateParentIds.add(toolMsg.id);
  }

  const byCreation = (a: MinimalMessage, b: MinimalMessage) =>
    toTime(a.createdAt) - toTime(b.createdAt) ||
    (positionMap.get(a.id) ?? 0) - (positionMap.get(b.id) ?? 0);

  const seenCandidateIds = new Set<string>();
  const candidates: MinimalMessage[] = [];
  for (const parentId of candidateParentIds) {
    for (const childId of childrenMap.get(parentId) || []) {
      if (seenCandidateIds.has(childId) || collected.has(childId) || excluded.has(childId))
        continue;
      const child = messageMap.get(childId);
      if (
        child?.role === 'assistant' &&
        child.agentId === ownerAgentId &&
        !isCallbackSignalTurn(child)
      ) {
        seenCandidateIds.add(childId);
        candidates.push(child);
      }
    }
  }

  if (candidates.length === 0) return;

  candidates.sort(byCreation);
  const wakeUps = candidates.filter(isWakeUpTurn);
  const branchCandidates = candidates.filter((m) => !isWakeUpTurn(m));

  const activeId = resolveActiveContinuationId(
    branchCandidates,
    assistant,
    messageMap,
    childrenMap,
    positionMap,
  );

  // Exclude unselected sibling branches so they do not become standalone units or inflate history
  for (const candidate of branchCandidates) {
    if (candidate.id !== activeId) {
      markSubtreeExcluded(candidate.id, messageMap, childrenMap, collected, excluded);
    }
  }

  if (branchCandidates.length > 0 && !activeId) {
    for (const wakeUp of wakeUps) {
      markSubtreeExcluded(wakeUp.id, messageMap, childrenMap, collected, excluded);
    }
    return;
  }

  const nextSteps: MinimalMessage[] = [];
  const activeContinuation = branchCandidates.find((m) => m.id === activeId);
  if (activeContinuation) nextSteps.push(activeContinuation);
  nextSteps.push(...wakeUps);
  nextSteps.sort(byCreation);

  for (const nextMsg of nextSteps) {
    collectAssistantGroupIds(
      nextMsg.id,
      messageMap,
      childrenMap,
      positionMap,
      collected,
      excluded,
      ownerAgentId,
    );
  }
};

/**
 * Check if a message is the start of a logical group
 */
const isGroupStart = (
  msg: MinimalMessage,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
): boolean => {
  // AssistantGroup: assistant with tools
  if (msg.role === 'assistant' && msg.tools && msg.tools.length > 0) {
    return true;
  }

  // AgentCouncil: tool message with agentCouncil metadata
  if (msg.role === 'tool' && msg.metadata?.agentCouncil === true) {
    return true;
  }

  // Compare: message with compare metadata
  if (msg.metadata?.compare === true) {
    return true;
  }

  // Tasks: first task message in a group of multiple tasks with same parentId
  if (msg.role === 'task' && msg.parentId) {
    const siblings = childrenMap.get(msg.parentId) || [];
    const taskSiblings = siblings.filter((sid) => messageMap.get(sid)?.role === 'task');
    if (taskSiblings.length > 1 && taskSiblings[0] === msg.id) {
      return true;
    }
  }

  return false;
};

/**
 * Collect all message IDs in a logical group starting from a group-start message
 */
const collectGroupIds = (
  startId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  positionMap: Map<string, number>,
): { collected: Set<string>; excluded: Set<string> } => {
  const collected = new Set<string>();
  const excluded = new Set<string>();
  const startMsg = messageMap.get(startId);
  if (!startMsg) return { collected, excluded };

  // AssistantGroup
  if (startMsg.role === 'assistant' && startMsg.tools && startMsg.tools.length > 0) {
    collectAssistantGroupIds(startId, messageMap, childrenMap, positionMap, collected, excluded);
    return { collected, excluded };
  }

  // AgentCouncil: collect tool + all its children (and any tool chains they initiated)
  if (startMsg.role === 'tool' && startMsg.metadata?.agentCouncil === true) {
    collectAgentCouncilMembers(startId, messageMap, childrenMap, positionMap, collected, excluded);
    return { collected, excluded };
  }

  // Compare: collect message + all children
  if (startMsg.metadata?.compare === true) {
    collected.add(startId);
    const children = childrenMap.get(startId) || [];
    for (const childId of children) {
      collected.add(childId);
    }
    return { collected, excluded };
  }

  // Tasks: collect all task siblings
  if (startMsg.role === 'task' && startMsg.parentId) {
    const siblings = childrenMap.get(startMsg.parentId) || [];
    const taskSiblings = siblings.filter((sid) => messageMap.get(sid)?.role === 'task');
    if (taskSiblings.length > 1) {
      // Also include parent tool message
      collected.add(startMsg.parentId);
      for (const taskId of taskSiblings) {
        collected.add(taskId);
      }
      return { collected, excluded };
    }
  }

  // Not a group, just the message itself
  collected.add(startId);
  return { collected, excluded };
};

/**
 * Slice messages based on history count configuration
 * Uses group-aware counting: messages grouped together in the frontend
 * (AssistantGroup, AgentCouncil, Compare, Tasks) are counted as a single unit
 *
 * @param messages Original messages array
 * @param options Configuration options for slicing
 * @returns Sliced messages array
 */
export const getSlicedMessages = (
  messages: any[],
  options: {
    enableHistoryCount?: boolean;
    historyCount?: number;
  },
): any[] => {
  // if historyCount is not enabled, return all messages
  if (!options.enableHistoryCount || options.historyCount === undefined) return messages;

  // if historyCount is negative or set to 0, return empty array
  if (options.historyCount <= 0) return [];

  // Build message relationship maps
  const { messageMap, childrenMap, positionMap } = buildMessageMaps(messages as MinimalMessage[]);

  // Step 1: Identify all groups by walking forward
  // Build messageId → groupIndex mapping
  const messageToGroup = new Map<string, number>();
  const groups: Set<string>[] = [];
  const processed = new Set<string>();
  const excludedIds = new Set<string>();
  let groupIndex = 0;

  // Walk forward to identify all groups
  for (const msg of messages as MinimalMessage[]) {
    if (processed.has(msg.id)) continue;

    // Check if this message starts a group
    if (isGroupStart(msg, messageMap, childrenMap)) {
      const { collected: groupIds, excluded } = collectGroupIds(
        msg.id,
        messageMap,
        childrenMap,
        positionMap,
      );
      groups.push(groupIds);
      // Map each message in the group to this group index
      groupIds.forEach((id) => {
        messageToGroup.set(id, groupIndex);
        processed.add(id);
      });
      excluded.forEach((id) => {
        excludedIds.add(id);
        processed.add(id);
        messageToGroup.delete(id);
      });
      groupIndex++;
    } else {
      // Single message (not part of a group)
      const singleGroup = new Set([msg.id]);
      groups.push(singleGroup);
      messageToGroup.set(msg.id, groupIndex);
      processed.add(msg.id);
      groupIndex++;
    }
  }

  // Step 2: Walk backwards through messages to select last N groups
  const selectedGroupIndices = new Set<number>();
  for (
    let i = messages.length - 1;
    i >= 0 && selectedGroupIndices.size < options.historyCount;
    i--
  ) {
    const msg = messages[i] as MinimalMessage;
    if (excludedIds.has(msg.id)) continue;
    const groupIdx = messageToGroup.get(msg.id);
    if (groupIdx !== undefined) {
      selectedGroupIndices.add(groupIdx);
    }
  }

  // Step 3: Collect all message IDs from selected groups
  const selectedIds = new Set<string>();
  for (const groupIdx of selectedGroupIndices) {
    const group = groups[groupIdx];
    if (group) {
      group.forEach((id) => selectedIds.add(id));
    }
  }

  // Step 4: Filter original messages array to keep only selected messages
  // Preserve original order
  const result = messages.filter((msg: any) => selectedIds.has(msg.id) && !excludedIds.has(msg.id));

  log(
    `Group-aware truncation: ${messages.length} messages → ${groups.length} groups → kept ${selectedGroupIndices.size} groups (${result.length} messages)`,
  );

  return result;
};

/**
 * History Truncate Processor
 * Responsible for limiting message history based on configuration
 */
export class HistoryTruncateProcessor extends BaseProcessor {
  readonly name = 'HistoryTruncateProcessor';

  constructor(
    private config: HistoryTruncateConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const clonedContext = this.cloneContext(context);

    const originalCount = clonedContext.messages.length;

    // Apply group-aware history truncation
    clonedContext.messages = getSlicedMessages(clonedContext.messages, {
      enableHistoryCount: this.config.enableHistoryCount,
      historyCount: this.config.historyCount,
    });

    const finalCount = clonedContext.messages.length;
    const truncatedCount = originalCount - finalCount;

    // Update metadata
    clonedContext.metadata.historyTruncated = truncatedCount;
    clonedContext.metadata.finalMessageCount = finalCount;

    log(
      `History truncation completed (group-aware), truncated ${truncatedCount} messages (${originalCount} → ${finalCount})`,
    );

    return this.markAsExecuted(clonedContext);
  }
}
