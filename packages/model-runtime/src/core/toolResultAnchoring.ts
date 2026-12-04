import type { ToolActivationPlan } from '@lobechat/types';

import type { ChatCompletionTool, ChatStreamPayload, OpenAIChatMessage } from '../types';
import {
  prepareAnchoredMessages,
  splitAnchoredTools,
} from './protocols/openaiResponses/toolAnchoring';

export const TOOL_RESULT_TOOLS_NOTICE =
  'This is an incremental tools update. Previously declared tools remain available, and the functions below are available in addition to them. Call them as regular function calls.';

const renderDeclaredTools = (tools: ChatCompletionTool[]) =>
  [
    '<tools_added>',
    TOOL_RESULT_TOOLS_NOTICE,
    ...tools.map((tool) => JSON.stringify(tool.function)),
    '</tools_added>',
  ].join('\n');

const appendText = (content: OpenAIChatMessage['content'], text: string) =>
  typeof content === 'string'
    ? [content, text].filter(Boolean).join('\n\n')
    : [...content, { text, type: 'text' as const }];

// `tools` sits ahead of the conversation in the provider's cached prefix, so a tool appended
// mid-run invalidates the whole history. Keep `tools` and the system prompt as the run started
// and declare each activated tool in the result of the call that activated it.
export const anchorToolsInToolResults = async (
  payload: ChatStreamPayload,
  plan: ToolActivationPlan | undefined,
): Promise<ChatStreamPayload> => {
  const tools = payload.tools as ChatCompletionTool[] | undefined;
  if (!plan || !tools?.length) return payload;

  const messages = await prepareAnchoredMessages(payload.messages, tools, plan);
  const { anchored, requestTools } = splitAnchoredTools(messages, tools, {
    strictToolPairing: true,
  });
  if (anchored.size === 0) return payload;

  return {
    ...payload,
    messages: messages.map((message, index) => {
      const { toolsAdded: _toolsAdded, ...rest } = message;
      const declared = anchored.get(index);
      return declared
        ? { ...rest, content: appendText(rest.content, renderDeclaredTools(declared)) }
        : rest;
    }),
    tools: requestTools,
  };
};

export interface ToolResultAnchoringOptions {
  toolResultAnchoring?: string;
}

export const resolveToolResultAnchoring = ({
  baseURL,
  officialHosts,
  override,
}: {
  baseURL?: string;
  officialHosts: string[];
  override?: string;
}): boolean => {
  switch (override?.trim().toLowerCase()) {
    case '0':
    case 'false':
    case 'off': {
      return false;
    }
    case '1':
    case 'true':
    case 'on': {
      return true;
    }
    default: {
      if (!baseURL) return true;
      try {
        return officialHosts.includes(new URL(baseURL).hostname);
      } catch {
        return false;
      }
    }
  }
};
