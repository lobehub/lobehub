import debug from 'debug';

import type { ResourceContent, ToolCallContent } from '@/libs/mcp';
import { FileService } from '@/server/services/file';
import {
  processContentBlocks,
  type ProcessContentBlocksFn,
} from '@/server/services/mcp/contentProcessor';

import { resolveContentWorkspaceId } from './serverRuntimes/resolveWorkspaceScope';
import type { ToolExecutionContext } from './types';

const log = debug('lobe-server:tool-execution:mcp-media');

const hasMedia = (blocks: ToolCallContent[]) =>
  blocks.some(
    (block) =>
      block.type === 'image' ||
      block.type === 'audio' ||
      (block.type === 'resource' && !!(block as ResourceContent).resource?.blob),
  );

/**
 * Stores the media of an MCP result an agent run receives as the run's files,
 * as `tools.mcp.callTool` does for a client: the result then links each image
 * and carries it on `state.images`, so a vision model is given the image
 * instead of its base64 as text. Storage failing keeps the blocks as returned,
 * as before, without failing a tool that already ran. `undefined` when the run
 * has no user to store files for.
 */
export const createRunMcpMediaProcessor = (
  context: Pick<ToolExecutionContext, 'agentId' | 'serverDB' | 'userId' | 'workspaceId'>,
): ProcessContentBlocksFn | undefined => {
  const { serverDB, userId } = context;
  if (!serverDB || !userId) return;

  return async (blocks) => {
    if (!hasMedia(blocks)) return blocks;

    try {
      const workspaceId = await resolveContentWorkspaceId(context);
      return await processContentBlocks(blocks, new FileService(serverDB, userId, workspaceId));
    } catch (error) {
      log('MCP media upload failed, keeping the blocks as returned: %O', error);
      return blocks;
    }
  };
};
