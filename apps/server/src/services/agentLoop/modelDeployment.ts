import { ModelProvider } from 'model-bank';
import { z } from 'zod';

import { AiModelModel } from '@/database/models/aiModel';
import type { LobeChatDatabase } from '@/database/type';
import { resolveServerModel } from '@/server/modules/ModelRuntime';

const providers = new Set<string>([
  ModelProvider.Azure,
  ModelProvider.Spark,
  ModelProvider.Volcengine,
]);

// Other OpenAI-compatible runtimes can forward unknown fields upstream.
export function deploymentOptions(provider: string, name?: string) {
  return providers.has(provider) && name ? { deploymentName: name } : {};
}

export function deploymentAlias(config: unknown) {
  const card = z.object({ deploymentName: z.string().min(1) }).safeParse(config);
  return card.success ? card.data.deploymentName : undefined;
}

/** Freeze the same user-over-catalog alias as server LLM transport before
 * claiming a slot. Keep the logical model ID for policy, billing and UI. */
export async function resolveModelDeployment(
  db: LobeChatDatabase,
  userId: string,
  provider: string,
  model: string,
) {
  if (!providers.has(provider)) return;
  const row = await new AiModelModel(db, userId).findByIdAndProvider(model, provider);
  const custom = deploymentAlias(row?.config);
  if (custom) return custom;
  // A private model can be absent from the deployment-owned catalog.
  return (await resolveServerModel(provider, model).catch(() => undefined))?.deploymentName;
}
