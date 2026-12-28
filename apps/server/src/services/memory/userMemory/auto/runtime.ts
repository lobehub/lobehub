import { LOCKED_MEMORY_WRITER_MODEL } from '@lobechat/business-const';
import type { ModelRuntime } from '@lobechat/model-runtime';

import { AUTO_MEMORY_BILLING_METADATA } from '@/business/server/autoMemory';
import type { LobeChatDatabase } from '@/database/type';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

export interface AutoMemoryRuntime {
  /** Goes on every model call, so the deployment pays instead of the user. */
  billing: Record<string, unknown>;
  model: string;
  runtime: ModelRuntime;
}

/**
 * The model automatic memory runs on. It is always the deployment's own model: resolving it the
 * way chat does could pick a provider the user configured and spend the user's API key.
 */
export const getAutoMemoryRuntime = async (
  db: LobeChatDatabase,
  userId: string,
): Promise<AutoMemoryRuntime> => {
  if (!LOCKED_MEMORY_WRITER_MODEL)
    throw new Error('Automatic memory needs LOCKED_MEMORY_WRITER_MODEL to be set');

  const { model, provider } = LOCKED_MEMORY_WRITER_MODEL;
  return {
    billing: AUTO_MEMORY_BILLING_METADATA,
    model,
    runtime: await initModelRuntimeFromDB(db, userId, provider),
  };
};
