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
  id: string;
  metadata?: {
    agentCouncil?: boolean;
    compare?: boolean;
    [key: string]: any;
  } | null;
  parentId?: string;
  role: string;
  tool_call_id?: string;
  tools?: Array<{ id: string; result_msg_id?: string; [key: string]: any }>;
}

/**
 * Build helper maps for message relationships
 */
const buildMessageMaps = (messages: MinimalMessage[]) => {
  const messageMap = new Map<string, MinimalMessage>();
  const childrenMap = new Map<string, string[]>();

  // Build messageMap
  for (const msg of messages) {
    messageMap.set(msg.id, msg);
  }

  // Build childrenMap
  for (const msg of messages) {
    if (msg.parentId) {
      const parentChildren = childrenMap.get(msg.parentId) || [];
      parentChildren.push(msg.id);
      childrenMap.set(msg.parentId, parentChildren);
    }
  }

  return { childrenMap, messageMap };
};

/**
 * Collect tool messages associated with an assistant message.
 * Mirrors MessageCollector.collectToolMessages:
 * 1. Explicit link via tool.result_msg_id
 * 2. Fallback to child tool message matching parentId === assistant.id && tool_call_id === tool.id
 * 3. Legacy fallback when tool.id directly matches a tool message ID
 */
const collectToolMessages = (
  assistant: MinimalMessage,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
): MinimalMessage[] => {
  const tools = assistant.tools || [];
  if (tools.length === 0) return [];

  const assistantChildren = childrenMap.get(assistant.id) || [];
  const toolChildren = assistantChildren
    .map((id) => messageMap.get(id))
    .filter((msg): msg is MinimalMessage => msg?.role === 'tool');

  const collected: MinimalMessage[] = [];
  const collectedIds = new Set<string>();

  for (const tool of tools) {
    let toolMsg: MinimalMessage | undefined;

    if (tool.result_msg_id) {
      const explicit = messageMap.get(tool.result_msg_id);
      if (explicit?.role === 'tool') {
        toolMsg = explicit;
      }
    }

    if (!toolMsg) {
      toolMsg = toolChildren.find((child) => child.tool_call_id === tool.id);
    }

    if (!toolMsg) {
      const legacy = messageMap.get(tool.id);
      if (legacy?.role === 'tool') {
        toolMsg = legacy;
      }
    }

    if (toolMsg && !collectedIds.has(toolMsg.id)) {
      collected.push(toolMsg);
      collectedIds.add(toolMsg.id);
    }
  }

  return collected;
};

/**
 * Collect all message IDs in an AssistantGroup chain
 * Follows the same logic as MessageCollector.collectAssistantChain:
 * - Resolves tool messages via result_msg_id, parentId + tool_call_id, or legacy tool.id
 * - Walks both tool-anchored (next.parentId === toolMsg.id) and
 *   assistant-anchored (next.parentId === assistant.id) continuations
 * - Stops linear continuation when a tool fans out to an AgentCouncil or tasks
 */
const collectAssistantGroupIds = (
  assistantId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  collected: Set<string>,
): void => {
  const startAssistant = messageMap.get(assistantId);
  if (!startAssistant || startAssistant.role !== 'assistant') return;

  const groupAgentId = startAssistant.agentId;
  const queue: MinimalMessage[] = [startAssistant];

  while (queue.length > 0) {
    const assistant = queue.shift()!;
    if (collected.has(assistant.id)) continue;

    collected.add(assistant.id);

    const toolMessages = collectToolMessages(assistant, messageMap, childrenMap);
    const candidateParentIds: string[] = [];
    let hasFanOutTool = false;

    for (const toolMsg of toolMessages) {
      collected.add(toolMsg.id);

      const isCouncil = toolMsg.metadata?.agentCouncil === true;
      const toolChildren = childrenMap.get(toolMsg.id) || [];
      const hasTaskChild = toolChildren.some((cid) => messageMap.get(cid)?.role === 'task');

      if (isCouncil || hasTaskChild) {
        hasFanOutTool = true;
        continue;
      }

      candidateParentIds.push(toolMsg.id);
    }

    // Assistant-anchored continuations (siblings of tool rows) only count when
    // this step did not fan out to an AgentCouncil or async tasks.
    if (!hasFanOutTool) {
      candidateParentIds.push(assistant.id);
    }

    for (const parentId of candidateParentIds) {
      const childIds = childrenMap.get(parentId) || [];
      for (const childId of childIds) {
        if (collected.has(childId)) continue;
        const nextMsg = messageMap.get(childId);
        if (nextMsg?.role === 'assistant' && nextMsg.agentId === groupAgentId) {
          queue.push(nextMsg);
        }
      }
    }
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
): Set<string> => {
  const collected = new Set<string>();
  const startMsg = messageMap.get(startId);
  if (!startMsg) return collected;

  // AssistantGroup
  if (startMsg.role === 'assistant' && startMsg.tools && startMsg.tools.length > 0) {
    collectAssistantGroupIds(startId, messageMap, childrenMap, collected);
    return collected;
  }

  // AgentCouncil: collect tool + all its children (including member tool chains)
  if (startMsg.role === 'tool' && startMsg.metadata?.agentCouncil === true) {
    collected.add(startId);
    const children = childrenMap.get(startId) || [];
    for (const childId of children) {
      const child = messageMap.get(childId);
      if (child?.role === 'assistant' && child.tools && child.tools.length > 0) {
        collectAssistantGroupIds(childId, messageMap, childrenMap, collected);
      } else {
        collected.add(childId);
      }
    }
    return collected;
  }

  // Compare: collect message + all children
  if (startMsg.metadata?.compare === true) {
    collected.add(startId);
    const children = childrenMap.get(startId) || [];
    for (const childId of children) {
      collected.add(childId);
    }
    return collected;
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
      return collected;
    }
  }

  // Not a group, just the message itself
  collected.add(startId);
  return collected;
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
  const { messageMap, childrenMap } = buildMessageMaps(messages as MinimalMessage[]);

  // Step 1: Identify all groups by walking forward
  // Build messageId → groupIndex mapping
  const messageToGroup = new Map<string, number>();
  const groups: Set<string>[] = [];
  const processed = new Set<string>();
  let groupIndex = 0;

  // Walk forward to identify all groups
  for (const msg of messages as MinimalMessage[]) {
    if (processed.has(msg.id)) continue;

    // Check if this message starts a group
    if (isGroupStart(msg, messageMap, childrenMap)) {
      const groupIds = collectGroupIds(msg.id, messageMap, childrenMap);
      groups.push(groupIds);
      // Map each message in the group to this group index
      groupIds.forEach((id) => {
        messageToGroup.set(id, groupIndex);
        processed.add(id);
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
  const result = messages.filter((msg: any) => selectedIds.has(msg.id));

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
