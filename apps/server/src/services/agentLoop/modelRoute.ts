import { isRecord } from '@lobechat/utils/object';
import type { ModelAbilities } from 'model-bank';
import { z } from 'zod';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { AiModelModel } from '@/database/models/aiModel';
import type { LobeChatDatabase } from '@/database/type';
import {
  findEnabledServerChatModel,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { deploymentAlias, deploymentOptions } from './modelDeployment';

const parameters = z
  .object({
    deploymentName: z.string().optional(),
    frequency_penalty: z.number().finite().min(-2).max(2).nullish(),
    max_tokens: z.number().int().positive().nullish(),
    presence_penalty: z.number().finite().min(-2).max(2).nullish(),
    temperature: z.number().finite().min(0).max(2).nullish(),
    top_p: z.number().finite().min(0).max(1).nullish(),
  })
  .strict();

const limits = (n?: number | null) =>
  n != null && Number.isSafeInteger(n) && n > 0 ? n : undefined;

/** The model picker treats a non-empty abilities row as a full override.
 * An id on another provider never grants capabilities to an unknown route. */
export function capabilitiesFor(
  provider: string,
  model: string,
  userAbilities: unknown,
  card?: ModelAbilities | null,
  apiMode?: string,
) {
  const abilities =
    isRecord(userAbilities) && Object.keys(userAbilities).length > 0 ? userAbilities : card;
  const capabilities = ['text'];
  if (abilities?.functionCall === true) capabilities.push('tools');
  if (abilities?.reasoning === true) capabilities.push('reasoning');
  if (abilities?.vision === true) capabilities.push('image');
  if (abilities?.audio === true) capabilities.push('audio');
  if (abilities?.video === true) capabilities.push('video');
  if (abilities?.files === true) capabilities.push('files');
  // Only transports with scoped signature replay may receive opaque state.
  // A provider switch still invalidates it through routeRef.
  if (
    abilities?.reasoning === true &&
    (['google', 'googleVertexAI', 'anthropic', 'bedrock'].includes(provider) ||
      apiMode === 'responses' ||
      (['openai', 'azure', 'lobehub', 'githubcopilot'].includes(provider) &&
        /(?:^|\/)(?:claude-|gemini-|gpt-5|o[1-9])/i.test(model)))
  )
    capabilities.push('signatures');
  return capabilities;
}

export async function routeFacts(
  db: LobeChatDatabase,
  owner: { userId: string; workspaceId?: string | null },
  provider: string,
  model: string,
  optionsJson: string,
) {
  const workspace = owner.workspaceId ?? undefined;
  const [row, server, bank, mode] = await Promise.all([
    new AiModelModel(db, owner.userId, workspace).findByIdAndProvider(model, provider),
    findEnabledServerChatModel(provider, model).catch(() => undefined),
    loadModels(),
    resolveProviderResponseApiMode(db, owner.userId, provider, workspace),
  ]);
  const card = server ?? bank.find((item) => item.id === model && item.providerId === provider);
  const capabilities = capabilitiesFor(provider, model, row?.abilities, card?.abilities, mode);
  const declaredWindow = limits(row?.contextWindowTokens) ?? limits(card?.contextWindowTokens);
  const window = declaredWindow ?? 32768;
  const raw = parameters.parse(JSON.parse(optionsJson));
  // A switch can carry across sampling parameters, never the previous
  // endpoint. Freeze this route's alias from its own scoped model row.
  delete raw.deploymentName;
  const alias = deploymentAlias(row?.config) ?? deploymentAlias(card?.config);
  const cap = Math.min(limits(card?.maxOutput) ?? window - 1, window - 1);
  const reserved = Math.max(
    1,
    Math.min(cap, raw.max_tokens ?? Math.min(4096, Math.floor(window / 2))),
  );
  const options = Object.fromEntries(Object.entries(raw).filter(([, value]) => value != null));
  if (raw.max_tokens) options.max_tokens = reserved;
  return {
    capabilities,
    windowEstimated: declaredWindow === undefined,
    window,
    reserved,
    options: JSON.stringify({ ...options, ...deploymentOptions(provider, alias) }),
    protocol: mode ?? 'model-runtime',
  };
}
