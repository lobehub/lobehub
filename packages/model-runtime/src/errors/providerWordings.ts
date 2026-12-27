import type { ILobeAgentRuntimeErrorType } from '@lobechat/types';
import { AgentRuntimeErrorType } from '@lobechat/types';

import { type ErrorPattern, sub } from './patternEntry';

const wordings = (
  code: ILobeAgentRuntimeErrorType,
  values: (RegExp | string)[],
  provider?: string,
): ErrorPattern[] =>
  values.map((value) => ({
    code,
    match: typeof value === 'string' ? sub(value) : { kind: 'regex', value },
    ...(provider && { provider }),
  }));

/**
 * Provider and relay wordings harvested from the 2026-12 production residue.
 *
 * Left out on purpose: messages caused by how we build the request (unsupported schema keywords
 * or parameters), and the ones that only say the request is invalid. `InvalidRequestFormat` blames
 * the user and is not counted as a failure, so labelling them would hide our own bugs.
 */
export const PROVIDER_WORDING_PATTERNS: ErrorPattern[] = [
  ...wordings(AgentRuntimeErrorType.InsufficientQuota, [
    '今日份已用光',
    'Account is debtor',
    'above your tier',
    'Free tier supports',
    'Free access needs',
    'Free benefits are not available',
    'Telegram verification required',
  ]),
  ...wordings(AgentRuntimeErrorType.RateLimitExceeded, ['Upstream rate limit exceeded']),
  ...wordings(AgentRuntimeErrorType.InvalidProviderAPIKey, [
    'API key not valid',
    'missing or invalid bearer token',
    'Incorrect API key provided',
    // The key holds a character an HTTP header cannot carry.
    /\bBearer\b.*is an invalid header value/is,
  ]),
  ...wordings(AgentRuntimeErrorType.PermissionDenied, [
    // Relays that only serve official coding clients.
    '仅支持最新官方交互式编程客户端',
    '客户端存在异常',
    'client_not_allowed',
    'Invite more friends to unlock this model',
    'API Key 不允许使用该模型',
    'require beta access',
  ]),
  ...wordings(AgentRuntimeErrorType.LocationNotSupportError, ['unavailable in your region']),
  ...wordings(AgentRuntimeErrorType.NoAvailableChannel, [
    'not configured for any group',
    /当前分组.*不支持模型/,
  ]),
  ...wordings(AgentRuntimeErrorType.CapabilityNotSupported, [
    'function_declarations is not supported',
    // The model exists but is not served on the endpoint in use.
    'not supported on /v1/responses',
    'does not support chat completions',
    'is not available for this endpoint',
  ]),
  ...wordings(AgentRuntimeErrorType.ModelNotFound, [
    '模型不存在',
    '该模型已下架',
    'unknown provider for model',
    'no longer available on OpenRouter',
    // The status keeps a 400 about a deprecated parameter out; the lookahead, a retired address.
    /^4(?:04|10)\b(?!.*\b(?:endpoint|host|path|route|url)\b).*\b(?:deprecated|retired|no longer available)\b/is,
    /\bunsupported model\b(?!\s+(?:capabilit|config|feature|option|param|setting))/i,
  ]),
  // NIM answers an unknown model with 404 and a retired one with 410. The reason sits in
  // `detail`, which the OpenAI SDK drops.
  ...wordings(
    AgentRuntimeErrorType.ModelNotFound,
    [/^4(?:04|10) status code \(no body\)/],
    'nvidia',
  ),
  ...wordings(AgentRuntimeErrorType.ProviderServiceUnavailable, [
    'An upstream recovery check is in progress',
    'Модель перегружена',
    // Names what is down, so a quoted "… is temporarily unavailable" about something else stays out.
    /\b(?:model|service)\b[^\n.]{0,60}\bis temporarily unavailable\b/i,
    'Model is unavailable',
    '服务当前繁忙',
    'maintenance_mode',
    'paused until further notice',
    '暂停供应',
  ]),
  ...wordings(AgentRuntimeErrorType.ProviderStreamInterrupted, [
    'stream was interrupted by a temporary service issue',
  ]),
  ...wordings(AgentRuntimeErrorType.ProviderContentPolicyViolation, [
    // LobeHub Cloud's own wording for a refused prompt and for the pause that follows.
    'Content policy check failed',
    'after a content safety refusal',
    'blocked by content policy',
    'violates our usage policy',
    'Sexual content involving minors is not allowed',
    "search provider's content policy",
    'request blocked by moderation policy',
    '请求内容未通过内容审核',
    'provider declined this request (cybersecurity policy)',
    'repeated moderation flags',
    "I'm sorry, I can't help with that request",
  ]),
  ...wordings(AgentRuntimeErrorType.InvalidRequestFormat, ['does not represent a valid image']),
  ...wordings(AgentRuntimeErrorType.UpstreamGatewayError, [
    'The request body was not received in time',
  ]),
];
