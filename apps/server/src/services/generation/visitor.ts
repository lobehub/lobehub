import { BRANDING_PROVIDER } from '@lobechat/business-const';
import type { SpendOrigin } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { ProviderConfigReader } from '@/server/modules/ModelRuntime';

/** The task owner, provider and attribution must stay in lockstep, including on retries. */
export const assertVisitorGenerationScope = (
  origin: SpendOrigin | undefined,
  provider: string,
  userId: string,
  workspaceId?: string | null,
) => {
  const visitor = origin?.visitorShare;
  if (
    !origin ||
    !visitor ||
    !visitor.visitorUserId ||
    !visitor.agentId ||
    !visitor.shareId ||
    origin.agentShare ||
    origin.billingAgentId ||
    provider !== BRANDING_PROVIDER ||
    visitor.visitorUserId !== userId ||
    visitor.workspaceId !== (workspaceId ?? null) ||
    visitor.workspaceId === ''
  )
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Invalid generation scope' });
};

/** Keep runtime hooks but never read the visitor's provider row, SDK overrides or secrets. */
export const generationProviderConfig = (
  origin: SpendOrigin | undefined,
  provider: string,
  userId: string,
  workspaceId?: string,
): [ProviderConfigReader?] => {
  if (!origin?.visitorShare) return [];
  assertVisitorGenerationScope(origin, provider, userId, workspaceId);
  return [async () => undefined];
};

// The generation schemas otherwise allow arbitrary provider extensions. Only
// text-to-media settings are safe without conversation-bound reference grants.
const textGenerationSettings = new Set([
  'aspectRatio',
  'background',
  'cameraFixed',
  'cfg',
  'duration',
  'generateAudio',
  'height',
  'negativePrompt',
  'outputFormat',
  'prompt',
  'quality',
  'resolution',
  'seed',
  'size',
  'steps',
  'width',
]);

export const assertVisitorGenerationInput = (params: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(params)) {
    if (value == null) continue;
    if (
      !textGenerationSettings.has(key) ||
      !['string', 'boolean', 'number'].includes(typeof value)
    ) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Only text-to-media generation is available',
      });
    }
  }
};
