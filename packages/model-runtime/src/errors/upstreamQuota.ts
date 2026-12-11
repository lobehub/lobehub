import { AgentRuntimeErrorType, type ChatMessageError } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

const QUOTA_CODES = new Set(['insufficient_quota', 'insufficient_user_quota']);

export const getUpstreamQuotaCode = (body: unknown): string | undefined => {
  let detail = body;
  for (let depth = 0; depth < 3 && isRecord(detail); depth++) {
    if (typeof detail.code === 'string' && QUOTA_CODES.has(detail.code)) return detail.code;
    detail = detail.error;
  }
};

// These wrappers can mask a provider-specific reason with a generic HTTP failure.
const ambiguousQuotaTypes = new Set<ChatMessageError['type']>([
  AgentRuntimeErrorType.ProviderBizError,
  AgentRuntimeErrorType.UpstreamHttpError,
  AgentRuntimeErrorType.RateLimitExceeded,
  AgentRuntimeErrorType.QuotaLimitReached,
]);

export const hasExplicitUpstreamQuota = ({ body, type }: ChatMessageError): boolean =>
  ambiguousQuotaTypes.has(type) && !!getUpstreamQuotaCode(body);
