import { randomUUID } from 'node:crypto';

import { type AgentShareFileProvenance, FileSource } from '@lobechat/types';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { FileService } from '@/server/services/file';

interface StoreToolResultImageParams {
  /** Set when a visitor of a shared Agent runs the tool: the copy is theirs, not the owner's. */
  agentShare?: AgentShareFileProvenance;
  buffer: Buffer;
  filename: string;
  mediaType: string;
  serverDB: LobeChatDatabase;
  userId: string;
  /** The workspace the stored file belongs to. */
  workspaceId?: string;
}

/**
 * Stores an image a tool read, as an entry of the result's `state.images`: that is where the
 * context builder finds the images a vision model gets. Stored like an exportFile upload: inside
 * the user's quota, private to them, and kept out of the library as a tool result.
 */
export const storeToolResultImage = async ({
  agentShare,
  buffer,
  filename,
  mediaType,
  serverDB,
  userId,
  workspaceId,
}: StoreToolResultImageParams) => {
  // A visitor follows the link to the stored copy, which should not name the owner.
  const pathname = `files/${agentShare ? 'agent-share' : userId}/${randomUUID()}/${filename}`;
  const quotaCheck = (transaction?: Transaction) =>
    businessFileUploadCheck({
      actualSize: buffer.length,
      inputSize: buffer.length,
      transaction,
      url: pathname,
      userId,
      workspaceId,
    });
  await quotaCheck();
  const { fileId, url } = await new FileService(serverDB, userId, workspaceId).uploadFromBuffer(
    buffer,
    mediaType,
    pathname,
    quotaCheck,
    {
      ...(agentShare && { agentShare }),
      ref: { type: 'message' },
      source: FileSource.ToolResult,
      visibility: 'private',
    },
  );
  return { fileId, mediaType, url };
};
