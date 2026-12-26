import { BRANDING_PROVIDER } from '@lobechat/business-const';
import type { AiFullModelCard } from 'model-bank';

import { assertVisitorGenerationScope } from '@/server/services/generation/visitor';
import { loadVisitorGenerationModels } from '@/server/services/generation/visitorModels';

import type { ToolExecutionContext } from '../types';
import { buildToolSpendOrigin } from './spendOrigin';

export const generationToolContext = (context: ToolExecutionContext, type: 'image' | 'video') => {
  const spendOrigin = buildToolSpendOrigin(context);
  const visitor = spendOrigin?.visitorShare;
  const provider = context.agentShareVisitor?.visitorScope?.provider;
  const { clientIp, topicId } = context;
  if (visitor) {
    if (!topicId || !provider) throw new Error('Missing generation scope');
    assertVisitorGenerationScope(spendOrigin, provider, visitor.visitorUserId, visitor.workspaceId);
  }
  const visibility = visitor ? 'private' : context.agentVisibility;
  return {
    callerContext: {
      clientIp,
      ...(visitor && topicId && { generationShareScope: { topicId, type } }),
      spendOrigin,
      userId: visitor ? visitor.visitorUserId : context.userId,
      workspaceId: visitor ? (visitor.workspaceId ?? undefined) : context.workspaceId,
    },
    visibility: visibility ? { visibility } : {},
    visitor,
  };
};

/** Never enumerate personal providers or custom model cards on behalf of a shared agent. */
export const listVisitorGenerationModels = async <T>(
  userId: string,
  type: 'image' | 'video',
  { provider, limit }: { limit: number; provider?: string },
  normalize: (model: AiFullModelCard) => T,
) => {
  if (provider && provider !== BRANDING_PROVIDER)
    throw new Error('Unsupported generation provider');
  const models = (await loadVisitorGenerationModels(userId, type)).slice(0, limit).map(normalize);
  return {
    providers: models.length ? [{ id: BRANDING_PROVIDER, models, name: BRANDING_PROVIDER }] : [],
    totalModels: models.length,
  };
};
