import type { ReasoningEffortLevel } from 'model-bank/aiModel';

import { AiModelModel } from '@/database/models/aiModel';
import type { LobeChatDatabase } from '@/database/type';
import { resolveModelExtendParamsForUser } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextHints';

import { ApiException } from '../common/errors';

export interface ReasoningEffortScope {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export const assertReasoningEffortLevel = async (
  { db, userId, workspaceId }: ReasoningEffortScope,
  { model, provider }: { model: string; provider: string },
  level: ReasoningEffortLevel,
) => {
  const { modelReasoningEffort } = await resolveModelExtendParamsForUser({
    aiModelModel: new AiModelModel(db, userId, workspaceId),
    model,
    provider,
  });
  if (!modelReasoningEffort?.levels.includes(level)) {
    throw new ApiException(
      400,
      'validation_error',
      `Invalid request: ${model} does not take reasoning effort ${level}`,
      [
        {
          message: modelReasoningEffort
            ? `One of: ${modelReasoningEffort.levels.join(', ')}`
            : 'This model has no reasoning effort levels',
          path: 'body.reasoningEffort',
        },
      ],
    );
  }
  return modelReasoningEffort;
};
