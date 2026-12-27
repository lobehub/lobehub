import type { AgentSkillErrorCode } from '@lobechat/builtin-tool-skills';
import type { SkillAuthoringService } from '@lobechat/builtin-tool-skills/executionRuntime';

import { lambdaClient } from '@/libs/trpc/client';

/** Reverse of `toTRPCCode` in the `agentSkillRegistry` router. */
const REGISTRY_CODE_BY_TRPC_CODE: Record<string, AgentSkillErrorCode> = {
  BAD_REQUEST: 'INVALID',
  CONFLICT: 'NAME_TAKEN',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  PRECONDITION_FAILED: 'STALE',
};

/** Re-tags a tRPC failure with the registry code, so the tool runtime can hint the model. */
const withRegistryCode = async <T>(request: Promise<T>): Promise<T> => {
  try {
    return await request;
  } catch (error) {
    const trpcCode = (error as { data?: { code?: unknown } } | undefined)?.data?.code;
    const code = typeof trpcCode === 'string' ? REGISTRY_CODE_BY_TRPC_CODE[trpcCode] : undefined;
    if (code && error instanceof Error) Object.assign(error, { code });
    throw error;
  }
};

/**
 * An agent's own skills over tRPC, for the skills tool's authoring APIs when
 * the browser executes the call (no agent gateway). The origin of a write is
 * set by the server; only the operation id travels from here.
 */
export const agentSkillRegistryService: SkillAuthoringService = {
  createSkill: ({ origin, ...params }) =>
    withRegistryCode(
      lambdaClient.agentSkillRegistry.createSkill.mutate({
        ...params,
        operationId: origin?.operationId,
      }),
    ),
  getSkill: (params) => withRegistryCode(lambdaClient.agentSkillRegistry.getSkill.query(params)),
  listSkills: (params) =>
    withRegistryCode(lambdaClient.agentSkillRegistry.listSkills.query(params)),
  updateSkill: ({ origin, ...params }) =>
    withRegistryCode(
      lambdaClient.agentSkillRegistry.updateSkill.mutate({
        ...params,
        operationId: origin?.operationId,
      }),
    ),
};
