import type { ChatErrorHeterogeneousContext, ChatMessageError } from '@lobechat/types';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import {
  buildHeterogeneousAgentAuthRequiredError,
  buildHeterogeneousAgentCliNotFoundError,
  isLocalHeterogeneousType,
  isLocalRuntimeHeterogeneousType,
} from '../config';
import { classifyCliFailureText } from './cliFailureText';
import { classifyCliQuotaMessage, parseCliQuotaIsoResetAt } from './cliQuota';
import {
  formatHeteroErrorId,
  HETERO_ERROR_SPECS,
  type HeteroErrorKind,
  type HeteroErrorSpec,
} from './specs';

const GUIDE_KINDS: Record<string, HeteroErrorKind> = {
  auth_required: 'auth_required',
  cli_not_found: 'cli_not_found',
  overloaded: 'server_overloaded',
  rate_limit: 'usage_limit',
  working_directory_not_found: 'working_directory_not_found',
};

/** The guide card's own fields (sign-in / install help) for a failure recognized by its text. */
const guideOf = (kind: HeteroErrorKind, agentType: string, stderr: string) => {
  if (!isLocalHeterogeneousType(agentType)) return;
  if (kind === 'auth_required')
    return buildHeterogeneousAgentAuthRequiredError({ agentType, stderr });
  if (kind === 'cli_not_found')
    return buildHeterogeneousAgentCliNotFoundError({ agentType, stderr });
};

const knownKind = (value: unknown): HeteroErrorKind | undefined =>
  typeof value === 'string' && Object.hasOwn(HETERO_ERROR_SPECS, value)
    ? (value as HeteroErrorKind)
    : undefined;

const classificationOf = (spec: HeteroErrorSpec) => ({
  attribution: spec.attribution,
  category: spec.category,
  countAsFailure: spec.countAsFailure,
  errorRef: formatHeteroErrorId(spec.kind),
  isFallback: spec.isFallback ?? false,
  numericId: spec.numericId,
  retryable: spec.retryable,
  severity: spec.severity,
  type: AgentRuntimeErrorType.HeteroAgentRuntimeError,
});

/** A CLI failure no classifier claimed. The body stays as is, so no guide card picks it up. */
const normalizeUnclassified = (error: ChatMessageError, fromCli: boolean): ChatMessageError =>
  error.type === AgentRuntimeErrorType.HeteroAgentRuntimeError ||
  (fromCli && error.type === AgentRuntimeErrorType.AgentRuntimeError)
    ? { ...error, ...classificationOf(HETERO_ERROR_SPECS.agent_failed) }
    : error;

/** Recover classified CLI failures without losing their guide payload or diagnostics. */
export const normalizeHeterogeneousMessageError = (
  error: ChatMessageError,
  agentTypeHint?: string,
): ChatMessageError => {
  const body = isRecord(error.body) ? error.body : {};
  const agentType = typeof body.agentType === 'string' ? body.agentType : agentTypeHint;
  if (
    !agentType ||
    !(isLocalHeterogeneousType(agentType) || isLocalRuntimeHeterogeneousType(agentType))
  )
    return normalizeUnclassified(error, false);
  const details = isRecord(body.details) ? body.details : {};
  let kind = knownKind(details.kind) ?? knownKind(body.code);
  const message = [error.message, body.message, body.error, body.stderr]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
  // A CLI that dies on its own quota before any adapter saw a stream reaches
  // here as a bare { message } — Kimi Code exits with `error: failed to run
  // prompt: provider.auth_error: 403 You've reached your weekly (7-day) usage
  // limit…`. Read it back for EVERY local CLI, not just CC: they all bill
  // against their own subscription, and an unclassified quota rejection
  // renders as the generic JSON card with no reset/schedule/transfer action.
  // Never inferred from a bare 429 or a throttle that disclaims the plan
  // limit — `classifyCliQuotaMessage` requires explicit user-quota wording.
  // Also reclassify `server_overloaded` / `agent_failed` payloads emitted by
  // older CLIs that fell back to overload/generic before learning the wording.
  const quota =
    !kind || kind === 'server_overloaded' || kind === 'agent_failed'
      ? classifyCliQuotaMessage(message)
      : undefined;
  if (quota) kind = quota.kind;
  const isoResetAt = quota?.kind === 'usage_limit' ? parseCliQuotaIsoResetAt(message) : undefined;
  kind ??=
    typeof body.code === 'string' && Object.hasOwn(GUIDE_KINDS, body.code)
      ? GUIDE_KINDS[body.code]
      : undefined;
  const textKind = kind ? undefined : classifyCliFailureText(message);
  kind ??= textKind;
  if (!kind) return normalizeUnclassified(error, true);
  const spec = HETERO_ERROR_SPECS[kind];
  const guide = textKind && guideOf(textKind, agentType, message);
  return {
    ...error,
    ...classificationOf(spec),
    body: {
      ...guide,
      ...body,
      agentType,
      code: spec.guideCode ?? body.code ?? kind,
      details: { ...details, kind },
      message: guide?.message ?? (typeof body.message === 'string' ? body.message : error.message),
      ...(spec.guideCode === 'rate_limit' ? { clearEchoedContent: true } : {}),
      // CLIs that only print prose carry no structured `rate_limit_info`;
      // naming the window it rejected lets the guide card say which limit
      // ran out instead of just "quota exhausted".
      ...((quota?.rateLimitType || isoResetAt) && !isRecord(body.rateLimitInfo)
        ? {
            rateLimitInfo: {
              ...(quota?.rateLimitType ? { rateLimitType: quota.rateLimitType } : {}),
              ...(isoResetAt ? { resetsAt: isoResetAt } : {}),
              status: 'rejected',
            },
          }
        : {}),
    },
  };
};

/**
 * The stored error of a failed CLI run, for writers that know the run was one. The payload may
 * not name its agent, and CLIs released before `HeteroAgentRuntimeError` send `AgentRuntimeError`.
 */
export const toHeterogeneousRunError = (
  error: ChatMessageError,
  agentType?: string,
): ChatMessageError =>
  normalizeHeterogeneousMessageError(
    error.type === AgentRuntimeErrorType.AgentRuntimeError
      ? { ...error, type: AgentRuntimeErrorType.HeteroAgentRuntimeError }
      : error,
    agentType,
  );

/** Project only documented, non-sensitive fields into webhook payloads. */
export const readHeterogeneousErrorContext = (
  error: ChatMessageError | undefined,
): ChatErrorHeterogeneousContext | undefined => {
  if (!error) return;
  const normalized = normalizeHeterogeneousMessageError(error);
  const body = isRecord(normalized.body) ? normalized.body : {};
  const details = isRecord(body.details) ? body.details : {};
  const kind = knownKind(details.kind);
  if (!kind || typeof body.agentType !== 'string' || !isLocalHeterogeneousType(body.agentType))
    return;
  const info = isRecord(body.rateLimitInfo) ? body.rateLimitInfo : {};
  const rejectedQuota = kind === 'usage_limit' && info.status === 'rejected';
  return {
    agentType: body.agentType,
    kind,
    ...(rejectedQuota && typeof info.rateLimitType === 'string'
      ? { rateLimitType: info.rateLimitType }
      : {}),
    ...(rejectedQuota &&
    typeof info.resetsAt === 'number' &&
    Number.isFinite(info.resetsAt) &&
    info.resetsAt > 0 &&
    info.resetsAt < 8640000000000
      ? { resetsAt: info.resetsAt }
      : {}),
  };
};
