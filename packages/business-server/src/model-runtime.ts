import type { ModelRuntimeHooks } from '@lobechat/model-runtime';
import type { UIChatMessage } from '@lobechat/types';

export interface ResolveExecutionModelParams {
  messages?: UIChatMessage[];
  model: string;
  provider: string;
  topicId?: string;
  trigger?: string;
  userAgent?: string;
  userId?: string;
  workspaceId?: string;
}

export function getBusinessModelRuntimeHooks(
  _userId: string,
  _provider: string,
  _workspaceId?: string,
): ModelRuntimeHooks | undefined {
  return undefined;
}

/**
 * Resolves a virtual or alias model id to the concrete model id that will execute
 * the call, so parameter resolution and replay policies match the target model
 * while requests still carry the requested id.
 */
export async function resolveExecutionModelId({
  model,
}: ResolveExecutionModelParams): Promise<string> {
  return model;
}
