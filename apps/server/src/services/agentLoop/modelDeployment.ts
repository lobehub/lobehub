import { ModelProvider } from 'model-bank';
import { z } from 'zod';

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
