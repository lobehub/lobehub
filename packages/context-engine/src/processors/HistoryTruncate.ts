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
  /** Absent only on a message that was never stored: the prompt that drives a run. */
  id: string;
  metadata?: {
    agentCouncil?: boolean;
    compare?: boolean;
    [key: string]: any;
  } | null;
  parentId?: string;
  role: string;
  tool_call_id?: string;
  /** Provider-shaped calls: how a run holds an answer it has not read back from the database. */
  tool_calls?: Array<{ id: string; [key: string]: any }>;
  tools?: Array<{ id: string; [key: string]: any }>;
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
 * Collect all message IDs in an AssistantGroup chain
 * Follows the same logic as MessageCollector.collectAssistantChain
 */
const collectAssistantGroupIds = (
  assistantId: string,
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
  collected: Set<string>,
): void => {
  const assistant = messageMap.get(assistantId);
  if (!assistant || assistant.role !== 'assistant') return;

  // Mark assistant as collected
  collected.add(assistantId);

  // Get the agentId from the first assistant in chain
  const groupAgentId = assistant.agentId;

  // Collect tool messages
  const tools = assistant.tools || [];
  for (const tool of tools) {
    const toolId = tool.id;
    const toolMsg = messageMap.get(toolId);
    if (!toolMsg) continue;

    // Mark tool as collected
    collected.add(toolId);

    // Check if tool has agentCouncil metadata (stop here if true)
    if (toolMsg.metadata?.agentCouncil === true) continue;

    // Check if tool has multiple task children (stop here if true)
    const toolChildren = childrenMap.get(toolId) || [];
    const taskChildren = toolChildren.filter((cid) => messageMap.get(cid)?.role === 'task');
    if (taskChildren.length > 1) continue;

    // Find first child of tool message
    const firstChildId = toolChildren[0];
    if (!firstChildId) continue;

    const nextMsg = messageMap.get(firstChildId);
    if (!nextMsg) continue;

    // If next message is assistant with same agentId, recurse
    if (nextMsg.role === 'assistant' && nextMsg.agentId === groupAgentId) {
      collectAssistantGroupIds(firstChildId, messageMap, childrenMap, collected);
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

  // AgentCouncil: collect tool + all its children
  if (startMsg.role === 'tool' && startMsg.metadata?.agentCouncil === true) {
    collected.add(startId);
    const children = childrenMap.get(startId) || [];
    for (const childId of children) {
      collected.add(childId);
      // Also collect their tool messages if they have any
      const child = messageMap.get(childId);
      if (child?.tools) {
        for (const tool of child.tools) {
          collected.add(tool.id);
        }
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
 * Group a list as it is read back from the database
 */
const groupMessages = (
  messages: MinimalMessage[],
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
): Set<string>[] => {
  const groups: Set<string>[] = [];
  const processed = new Set<string>();

  for (const msg of messages) {
    if (processed.has(msg.id)) continue;

    const group = isGroupStart(msg, messageMap, childrenMap)
      ? collectGroupIds(msg.id, messageMap, childrenMap)
      : new Set([msg.id]);
    groups.push(group);
    group.forEach((id) => processed.add(id));
  }

  return groups;
};

/** A user message without an id was never stored: it is the prompt that drives the run. */
const isUnstoredPrompt = (msg: MinimalMessage): boolean => msg.role === 'user' && !msg.id;

/**
 * An assistant turn that is still open while walking the list: its latest answer
 * called tools, so the results and the next answer belong to the same turn.
 */
interface OpenTurn {
  agentId?: string;
  callIds: Set<string>;
  group: Set<string>;
}

const getCallIds = (msg: MinimalMessage): string[] => {
  const calls = msg.tools?.length ? msg.tools : (msg.tool_calls ?? []);
  return calls.map((call) => call.id);
};

/** A run's own answers carry no agentId, so a missing one matches. */
const isSameAgent = (a?: string, b?: string): boolean => !a || !b || a === b;

/**
 * Group the list of a run whose prompt was never stored.
 *
 * Other runs read their list back folded, one `assistantGroup` node per turn.
 * This one is held as separate messages from start to end, so its turns are put
 * together here: an answer that calls tools, the results, and the answers that
 * follow, up to the first answer without calls or the next other message.
 */
const groupRunMessages = (
  messages: MinimalMessage[],
  messageMap: Map<string, MinimalMessage>,
  childrenMap: Map<string, string[]>,
): Set<string>[] => {
  const groups: Set<string>[] = [];
  const groupOf = new Map<string, Set<string>>();
  let turn: OpenTurn | undefined;

  const add = (group: Set<string>, id: string) => {
    group.add(id);
    groupOf.set(id, group);
  };
  const addGroup = (ids: Iterable<string>): Set<string> => {
    const group = new Set<string>();
    groups.push(group);
    for (const id of ids) add(group, id);
    return group;
  };

  for (const msg of messages) {
    if (groupOf.has(msg.id)) {
      turn = undefined;
      continue;
    }

    if (msg.role === 'assistant' && !msg.metadata?.compare) {
      const openTurn: OpenTurn | undefined =
        turn && isSameAgent(turn.agentId, msg.agentId) ? turn : undefined;
      const group = openTurn?.group ?? addGroup([]);
      add(group, msg.id);

      const callIds = getCallIds(msg);
      turn =
        callIds.length > 0
          ? {
              agentId: openTurn?.agentId ?? msg.agentId,
              callIds: new Set([...(openTurn?.callIds ?? []), ...callIds]),
              group,
            }
          : undefined;
      continue;
    }

    if (msg.role === 'tool' && !msg.metadata?.agentCouncil) {
      if (turn && msg.tool_call_id && turn.callIds.has(msg.tool_call_id)) {
        add(turn.group, msg.id);
        continue;
      }
      // Bookkeeping rows a group tool writes under its own result.
      const parent = msg.parentId ? messageMap.get(msg.parentId) : undefined;
      const parentGroup = parent?.role === 'tool' ? groupOf.get(parent.id) : undefined;
      if (parentGroup) {
        add(parentGroup, msg.id);
        continue;
      }
    }

    addGroup(
      isGroupStart(msg, messageMap, childrenMap)
        ? collectGroupIds(msg.id, messageMap, childrenMap)
        : [msg.id],
    );
    turn = undefined;
  }

  return groups;
};

/**
 * Slice messages based on history count configuration
 * Uses group-aware counting: messages grouped together in the frontend
 * (AssistantGroup, AgentCouncil, Compare, Tasks) are counted as a single unit
 *
 * A prompt that was never stored cannot be read back, so it is always kept. It
 * takes a slot like any user message, but only when the limit reaches it.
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

  const unstoredPrompt = (messages as MinimalMessage[]).find(isUnstoredPrompt);

  // Step 1: Identify all groups by walking forward
  // Build messageId → groupIndex mapping
  const messageToGroup = new Map<string, number>();
  const groups: Set<string>[] = unstoredPrompt
    ? groupRunMessages(messages, messageMap, childrenMap)
    : groupMessages(messages, messageMap, childrenMap);
  groups.forEach((group, groupIndex) => {
    group.forEach((id) => messageToGroup.set(id, groupIndex));
  });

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

  const promptGroupIdx = unstoredPrompt && messageToGroup.get(unstoredPrompt.id);
  if (promptGroupIdx !== undefined) selectedGroupIndices.add(promptGroupIdx);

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
