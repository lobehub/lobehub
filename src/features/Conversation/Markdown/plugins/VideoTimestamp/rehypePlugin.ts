import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import {
  KnowledgeBaseApiName,
  KnowledgeBaseIdentifier,
} from '@lobechat/builtin-tool-knowledge-base';
import { getVideoCitations, type VideoCitation } from '@lobechat/tool-view-model';
import { normalizeBuiltinToolIdentifier, type UIChatMessage } from '@lobechat/types';
import { SKIP, visit } from 'unist-util-visit';

export const VIDEO_TIMESTAMP_TAG = 'video-timestamp';
const clock = String.raw`(?:\d{1,2}:)?[0-5]?\d:[0-5]\d`;
const pattern = new RegExp(
  String.raw`(?<![\d:])(${clock})(?:\s*(?:[-–—~～]|至|到)\s*(${clock}))?(?![\d:])`,
  'g',
);
const seconds = (time: string) => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

// Resolve only this turn, including parallel results attached to an ancestor tool call.
export const findVideoCitation = (
  label: string | undefined,
  messageId: string,
  getMessage: (id: string) => UIChatMessage | undefined,
  getTool?: (callId: string) => UIChatMessage | undefined,
): VideoCitation | undefined => {
  if (typeof label !== 'string') return;
  const match = label.matchAll(pattern).next().value;
  if (!match || match[0] !== label) return;
  const start = seconds(match[1]);
  const end = match[2] ? seconds(match[2]) : undefined;
  let message = getMessage(messageId);
  let hit: VideoCitation | undefined;
  const visited = new Set<string>();
  const results = new Map<string, UIChatMessage>();
  while (message && message.role !== 'user' && !visited.has(message.id)) {
    visited.add(message.id);
    if (message.role === 'tool') results.set(message.id, message);
    if (message.role === 'assistant') {
      for (const call of message.tools ?? []) {
        const tool = (call.result_msg_id && getMessage(call.result_msg_id)) || getTool?.(call.id);
        if (tool?.parentId === message.id && tool.tool_call_id === call.id)
          results.set(tool.id, tool);
      }
    }
    message = message.parentId ? getMessage(message.parentId) : undefined;
  }
  for (const message of results.values()) {
    if (
      message.role === 'tool' &&
      message.plugin?.identifier &&
      (message.plugin.identifier === AgentDocumentsIdentifier ||
        normalizeBuiltinToolIdentifier(message.plugin.identifier) === KnowledgeBaseIdentifier) &&
      message.plugin.apiName === KnowledgeBaseApiName.searchKnowledgeBase &&
      !message.pluginError
    ) {
      for (const item of getVideoCitations(message.pluginState)) {
        if (
          Math.floor(item.startTime) !== start ||
          (end !== undefined && Math.ceil(item.endTime) !== end)
        )
          continue;
        if (hit && (hit.fileId !== item.fileId || hit.chunkId !== item.chunkId)) return;
        hit = item;
      }
    }
  }
  return hit;
};

export const rehypeVideoTimestamp = () => (tree: any) => {
  visit(tree, (node: any, index: number | undefined, parent: any) => {
    if (
      node.type === 'element' &&
      ['a', 'button', 'pre', VIDEO_TIMESTAMP_TAG].includes(node.tagName)
    )
      return SKIP;
    if (node.type !== 'text' || index === undefined || !parent || !node.value.includes(':')) return;
    const value: string = node.value;
    const parts = [];
    let from = 0;
    for (const match of value.matchAll(pattern)) {
      if (match.index > from) parts.push({ type: 'text', value: value.slice(from, match.index) });
      const label = match[0];
      parts.push({
        children: [{ type: 'text', value: label }],
        properties: { label },
        tagName: VIDEO_TIMESTAMP_TAG,
        type: 'element',
      });
      from = match.index + label.length;
    }
    if (!parts.length) return;
    if (from < value.length) parts.push({ type: 'text', value: value.slice(from) });
    parent.children.splice(index, 1, ...parts);
    return [SKIP, index + parts.length];
  });
};
