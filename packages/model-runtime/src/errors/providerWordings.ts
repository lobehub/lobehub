import type { ILobeAgentRuntimeErrorType } from '@lobechat/types';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { ModelProvider } from 'model-bank';

import { type ErrorPattern, sub } from './patternEntry';

const wordings = (
  code: ILobeAgentRuntimeErrorType,
  values: (RegExp | string)[],
  { exceptProvider, provider }: Pick<ErrorPattern, 'exceptProvider' | 'provider'> = {},
): ErrorPattern[] =>
  values.map((value) => ({
    code,
    match: typeof value === 'string' ? sub(value) : { kind: 'regex', value },
    ...(exceptProvider && { exceptProvider }),
    ...(provider && { provider }),
  }));

const thirdParty = (code: ILobeAgentRuntimeErrorType, values: (RegExp | string)[]) =>
  wordings(code, values, { exceptProvider: ModelProvider.LobeHub });

/**
 * Wordings from the 2026 full-year review of the catch-all buckets. Some of them also come back
 * from LobeHub's own provider, where the account, channel and request are ours: there they stay in
 * the catch-all, which counts as a failure.
 */
const THIRD_PARTY_WORDING_PATTERNS: ErrorPattern[] = [
  ...thirdParty(AgentRuntimeErrorType.ExceededContextWindow, [
    'exceeds the available context size',
    'Prompt exceeds max length',
    'Context window is full',
  ]),
  ...thirdParty(AgentRuntimeErrorType.InsufficientQuota, [
    'not available in your subscription tier',
    'Billing verification failed',
    'An active OpenCode Go subscription is required',
  ]),
  ...thirdParty(AgentRuntimeErrorType.RateLimitExceeded, [
    'Request was rejected due to rate limiting',
  ]),
  ...thirdParty(AgentRuntimeErrorType.ModelNotFound, [
    // A preview model whose trial ended; the provider names its replacement.
    /^404\b.*\bStealth\b.*\btesting period\b/is,
    /\bmodel is not found\b/i,
    'unknown aliased model',
  ]),
  ...thirdParty(AgentRuntimeErrorType.NoAvailableChannel, [
    'cannot be routed at the moment',
    /\b0 endpoints out of \d+ requested\b/i,
    'model route not found',
  ]),
  ...thirdParty(AgentRuntimeErrorType.ProviderServiceUnavailable, [
    'all eligible accounts are cooling down',
    'Service temporarily overloaded',
    'Service temporarily at capacity',
    'endpoint is paused',
  ]),
  ...thirdParty(AgentRuntimeErrorType.RemoteMediaDownloadTimeout, [
    'Download multimodal file timed out',
  ]),
  ...thirdParty(AgentRuntimeErrorType.RemoteMediaDownloadFailed, [
    'Error while downloading file',
    'Failed to read image type=url',
  ]),
  ...thirdParty(AgentRuntimeErrorType.UnsupportedClient, [
    'is only available on agentic harnesses',
    'free tier can only be used from within OpenCode',
  ]),
  ...thirdParty(AgentRuntimeErrorType.InvalidProviderAPIKey, [
    'Failed to refresh access token: 401',
    'Authorization header is missing or empty',
    '无效的令牌',
  ]),
  ...thirdParty(AgentRuntimeErrorType.CapabilityNotSupported, [
    'multimodal processing is not enabled',
    '请求模型不支持此内容',
  ]),
  ...thirdParty(AgentRuntimeErrorType.ExceededToolLimit, [/Invalid 'tools': array too long/]),
  ...thirdParty(AgentRuntimeErrorType.ExceededImageLimit, [
    /\bAt most \d+ image\(s\) may be provided\b/i,
  ]),
  ...thirdParty(AgentRuntimeErrorType.RequestBodyTooLarge, [
    /"code":\s*413,\s*"status":\s*"Payload Too Large"/,
    /\bstatus=413\b/,
  ]),
  ...thirdParty(AgentRuntimeErrorType.UserConfigError, [
    // The base URL already ends in the path the runtime appends.
    '/chat/completions/chat/completions',
    'requires Global regions',
  ]),
  ...thirdParty(AgentRuntimeErrorType.ProviderStreamInterrupted, [
    'Stream ended without receiving any events',
    'Upstream idle timeout exceeded',
    'upstream returned empty stream',
  ]),
  ...thirdParty(AgentRuntimeErrorType.ProviderNetworkError, ['您的网络可能存在异常波动']),
  ...thirdParty(AgentRuntimeErrorType.UpstreamGatewayError, [
    // Cloudflare's plain-text answer when the origin did not respond.
    /\berror code: 52\d\b/,
    /\b405 Not Allowed\b.*\bnginx\b/is,
  ]),
];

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
    'usage limit set on your key',
    'reached its spending limit',
    'requires an eligible paid billing account',
    'requires the Max or Ultra plan',
    '余额已用完',
    'Free tier limit reached',
    'API Key usage limits',
    'no active step plan subscription',
    'Key limit exceeded',
    /\binsufficient credits\b/i,
  ]),
  ...wordings(AgentRuntimeErrorType.RateLimitExceeded, [
    'Upstream rate limit exceeded',
    'exceeded token rate limit',
  ]),
  ...wordings(AgentRuntimeErrorType.InvalidProviderAPIKey, [
    'API key not valid',
    'missing or invalid bearer token',
    'Incorrect API key provided',
    // The key holds a character an HTTP header cannot carry.
    /\bBearer\b.*is an invalid header value/is,
  ]),
  ...wordings(AgentRuntimeErrorType.PermissionDenied, [
    'Invite more friends to unlock this model',
    'API Key 不允许使用该模型',
    'require beta access',
    'Request denied (ET-4105)',
    '所属分组已删除',
    'Upstream access forbidden',
  ]),
  // Relays that only serve certain client apps, mostly the official coding CLIs.
  ...wordings(AgentRuntimeErrorType.UnsupportedClient, [
    /仅支持[^\n。，]{0,40}客户端/,
    '客户端存在异常',
    'client_not_allowed',
    'Only Codex clients can use this group',
    'does not allow the current client',
  ]),
  ...wordings(AgentRuntimeErrorType.LocationNotSupportError, [
    'unavailable in your region',
    'not available in your country',
  ]),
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
    'cannot be used with the chat/completions endpoint',
    'does not support assistant message prefill',
  ]),
  ...wordings(AgentRuntimeErrorType.ExceededContextWindow, [
    'Please reduce the length of the messages or completion',
  ]),
  ...wordings(AgentRuntimeErrorType.ModelNotFound, [
    '模型不存在',
    '该模型已下架',
    '当前服务暂不支持该模型',
    'is not available for your group',
    'has not activated the model',
    "isn't included in OpenCode Go",
    'requested model is not recognized',
    'not registered or enabled in catalog',
    /\bmodel\b[^\n.]{0,80}\bis banned\b/i,
    /\bmodel (['"`])[^'"`\n]{1,120}\1 not found\b/i,
    'unknown provider for model',
    'no longer available on OpenRouter',
    // The status keeps a 400 about a deprecated parameter out; the lookahead, a retired address.
    /^4(?:04|10)\b(?!.*\b(?:endpoint|host|path|route|url)\b).*\b(?:deprecated|retired|no longer available)\b/is,
    /\bunsupported model\b(?!\s+(?:capabilit|config|feature|option|param|setting))/i,
  ]),
  // NIM answers an unknown model with 404 and a retired one with 410. The reason sits in
  // `detail`, which the OpenAI SDK drops.
  ...wordings(AgentRuntimeErrorType.ModelNotFound, [/^4(?:04|10) status code \(no body\)/], {
    provider: 'nvidia',
  }),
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
    /^424\b.*\bfailed dependency\b/i,
    'upstream model is overloaded',
    'group upstream load is saturated',
    'Model unavailable',
    '当前渠道暂时不可用',
  ]),
  ...wordings(AgentRuntimeErrorType.ProviderNetworkError, [
    'Failed to connect to upstream',
    'Upstream HTTP/2 stream failed',
  ]),
  ...wordings(AgentRuntimeErrorType.UpstreamMalformedResponse, [
    'returned an invalid stream response',
  ]),
  ...wordings(AgentRuntimeErrorType.RequestBodyTooLarge, [
    /the provided file exceeds the maximum supported size limit/i,
  ]),
  ...wordings(AgentRuntimeErrorType.ProviderStreamInterrupted, [
    'stream was interrupted by a temporary service issue',
    'The request failed before the response finished',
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
    'input text may contain sensitive information',
    /\bjailbreak attempt detected\b/i,
    'blocked by the content safety policy',
    'flagged for possible cybersecurity risk',
    'after an upstream policy refusal',
  ]),
  ...wordings(AgentRuntimeErrorType.InvalidRequestFormat, [
    'does not represent a valid image',
    /unsupported image format or invalid image data/i,
    /invalid image or video input/i,
    /image_decode_failed/i,
    /the image format could not be determined/i,
  ]),
  ...wordings(AgentRuntimeErrorType.UpstreamGatewayError, [
    'The request body was not received in time',
    // The proxy's own page, so the request never reached the provider's API.
    /<title>404 Not Found<\/title>.*\bnginx\b/is,
    '/_guard/html.js',
  ]),
  // Sending the media inline is what helps, see `inlineRejectedImages`.
  ...wordings(AgentRuntimeErrorType.RemoteMediaDownloadFailed, [
    'HTTP error while fetching media',
    'Images must use an inline base64',
    'Не удалось получить изображение по ссылке',
    'image download failed',
  ]),
  // The watchdog's text before it wrote a code of its own.
  ...wordings(AgentRuntimeErrorType.OperationInactivityTimeout, [
    'Operation abandoned: inactivity_watchdog',
    'Operation abandoned: partial snapshot recovered post-hoc',
  ]),
  // Our own preflight check, for errors stored without its code.
  ...wordings(AgentRuntimeErrorType.ExceededContextWindow, [
    /\bPrompt tokens \(\d+\) (?:leave less than|exceed the model context window)\b/,
  ]),
  ...wordings(AgentRuntimeErrorType.ProviderContentPolicyViolation, [
    '检测到该会话包含敏感信息',
    'blocked the request: PROHIBITED_CONTENT',
    'flagged as potentially violating our usage policy',
  ]),
  ...THIRD_PARTY_WORDING_PATTERNS,
];
