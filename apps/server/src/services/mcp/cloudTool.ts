import { safeParseJSON } from '@lobechat/utils';

import type { ToolCallContent } from '@/libs/mcp';

import { DiscoverService } from '../discover';
import type { FileService } from '../file';
import {
  contentBlocksToString,
  processContentBlocks,
  type ProcessContentBlocksFn,
  toMcpResultState,
} from './contentProcessor';

/** Who a cloud MCP call runs as, and where its media is stored. */
export interface CloudMcpCaller {
  discoverService: DiscoverService;
  /**
   * Stores image / audio blocks as files, so the text result links to them.
   * Without it or {@link processContentBlocks} the blocks are formatted as
   * returned (base64 data).
   */
  fileService?: FileService;
  /** Stores media blocks where there is no {@link fileService} (an agent run's own storage). */
  processContentBlocks?: ProcessContentBlocksFn;
  /** The user's Market token, sent when trusted-client auth is not configured. */
  userAccessToken?: string;
}

/** The agent runtime's caller: the user's trusted-client identity only. */
export const runtimeCloudMcpCaller = (
  userId?: string | null,
  processContentBlocks?: ProcessContentBlocksFn,
): CloudMcpCaller => ({
  discoverService: new DiscoverService({ userInfo: userId ? { userId } : undefined }),
  processContentBlocks,
});

/**
 * Run a tool of a marketplace MCP the market hosts (a "cloud" endpoint)
 * through the market's cloud gateway, by identifier. Shared by the agent
 * runtime's MCP executor and connector tool calls.
 */
export const callCloudMcpTool = async (
  params: { args?: string; identifier: string; toolName: string },
  caller: CloudMcpCaller,
) => {
  // Returns CloudGatewayResponse: { content: ToolCallContent[], isError?: boolean }
  const cloudResult = await caller.discoverService.callCloudMcpEndpoint({
    apiParams: safeParseJSON(params.args) || {},
    identifier: params.identifier,
    toolName: params.toolName,
    userAccessToken: caller.userAccessToken,
  });
  const rawContent = (cloudResult?.content ?? []) as ToolCallContent[];
  const { fileService } = caller;
  const processMedia = fileService
    ? (blocks: ToolCallContent[]) => processContentBlocks(blocks, fileService)
    : caller.processContentBlocks;
  const content =
    cloudResult?.isError || !processMedia ? rawContent : await processMedia(rawContent);

  return {
    content: contentBlocksToString(content),
    state: toMcpResultState({ ...cloudResult }, content),
    success: !cloudResult?.isError,
  };
};
