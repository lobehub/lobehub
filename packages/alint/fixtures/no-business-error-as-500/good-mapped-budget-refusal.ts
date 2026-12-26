// Fixture: a user-triggered model call whose runtime refusal is mapped to its
// spec status (402/429/403), so an out-of-credits reader gets a 4xx, not a 500.
import { type LobeChatDatabase } from '@lobechat/database';
import { getErrorCodeSpec } from '@lobechat/model-runtime';
import { TRPCError } from '@trpc/server';

import { DEFAULT_MINI_MODEL, DEFAULT_MINI_PROVIDER } from '@/const/settings';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { getTRPCErrorCodeFromStatus } from './status';
import { SUMMARY_SCHEMA, buildSummaryPrompt } from './prompt';

/** Summarizes a document for the reader who asked (`document.summarize`), on their quota. */
export const summarizeDocument = async (
  db: LobeChatDatabase,
  { content, userId, workspaceId }: { content: string; userId: string; workspaceId?: string },
) => {
  const runtime = await initModelRuntimeFromDB(db, userId, DEFAULT_MINI_PROVIDER, workspaceId);

  try {
    return await runtime.generateObject({
      messages: buildSummaryPrompt(content).messages,
      model: DEFAULT_MINI_MODEL,
      schema: SUMMARY_SCHEMA,
    });
  } catch (error) {
    const errorType = (error as { errorType?: string } | undefined)?.errorType;
    const status = errorType ? getErrorCodeSpec(errorType)?.httpStatus : undefined;
    if (status && status < 500) {
      throw new TRPCError({
        cause: error as Error,
        code: getTRPCErrorCodeFromStatus(status),
        message: errorType!,
      });
    }
    throw error;
  }
};
