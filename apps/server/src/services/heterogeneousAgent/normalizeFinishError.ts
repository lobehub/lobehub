import type {
  LocalHeterogeneousAgentType,
  LocalRuntimeHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import {
  readHeterogeneousErrorContext,
  toHeterogeneousRunError,
} from '@lobechat/heterogeneous-agents/errors';
import {
  classifyHeteroProcessFailure,
  isHeteroStatusGuideErrorData,
} from '@lobechat/heterogeneous-agents/processFailure';
import { AgentRuntimeErrorType, type ChatMessageError } from '@lobechat/types';

type HeterogeneousAgentType = LocalHeterogeneousAgentType | LocalRuntimeHeterogeneousAgentType;

export type HeterogeneousFinishError = {
  body?: Record<string, unknown>;
  message: string;
  type: string;
};

/**
 * Structured fallback when a heterogeneous producer finishes with `result: 'error'`
 * without reporting an error payload, preventing `agent_operations.error` from
 * landing as `NULL` (`unknown` in error telemetry).
 */
const buildMissingFinishError = (agentType: HeterogeneousAgentType): HeterogeneousFinishError =>
  toHeterogeneousRunError(
    {
      body: { agentType, reason: 'missing_finish_error' },
      message: `${agentType} finished with an error without reporting error details`,
      type: AgentRuntimeErrorType.HeteroAgentRuntimeError,
    },
    agentType,
  ) as HeterogeneousFinishError;

/**
 * Older or partially upgraded `lh hetero exec` producers can flatten an
 * adapter-classified terminal error before calling `heteroFinish`. Reclassify
 * the final payload at the server boundary so a recognizable authentication
 * failure always reaches the message row as the structured status-guide shape
 * (`body.agentType + body.code`) the web client renders.
 */
export const normalizeHeterogeneousFinishError = (
  agentType: HeterogeneousAgentType,
  error: HeterogeneousFinishError | undefined,
  options?: { fallbackOnMissing?: boolean },
): HeterogeneousFinishError | undefined => {
  if (!error) return options?.fallbackOnMissing ? buildMissingFinishError(agentType) : error;
  const type = AgentRuntimeErrorType.HeteroAgentRuntimeError;
  const normalized = toHeterogeneousRunError({ ...error, type }, agentType);
  if (readHeterogeneousErrorContext(normalized))
    return { ...normalized, message: normalized.message ?? error.message, type };

  // Nothing claimed it. CLIs released before the dedicated type send the generic one.
  const unclassified = toHeterogeneousRunError(
    error as ChatMessageError,
    agentType,
  ) as HeterogeneousFinishError;
  if (isHeteroStatusGuideErrorData(error.body)) return unclassified;

  const body = error.body;
  const bodyDetails = body
    ? [body.message, body.error, body.stderr]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join('\n')
    : '';
  const detail = [error.message, bodyDetails].filter(Boolean).join('\n');
  const classified = classifyHeteroProcessFailure({ agentType, detail });

  if (!classified) return unclassified;

  return toHeterogeneousRunError({
    body: { ...classified },
    message: classified.message,
    type,
  }) as HeterogeneousFinishError;
};
