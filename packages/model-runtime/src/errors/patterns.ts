import { AgentRuntimeErrorType } from '@lobechat/types';

import { MODEL_CONNECTION_PATTERNS } from './connectionPatterns';
import { type ErrorPattern, sub } from './patternEntry';
import { PROVIDER_WORDING_PATTERNS } from './providerWordings';

export type { ErrorPattern } from './patternEntry';

/**
 * Source of truth for upstream-message-driven error classification.
 *
 * Layout: one section per `AgentRuntimeErrorType`. Within a section, patterns
 * are roughly grouped by provider. Adding a new pattern is a one-line addition.
 *
 * Provenance: most entries are harvested from the agent-gateway production
 * dashboard plus the previous `isXxxError.ts` utilities under
 * `packages/model-runtime/src/utils/`.
 */
export const ERROR_PATTERNS: ErrorPattern[] = [
  // ─────────────────────────────────────────────────────────────────────────
  // DatabasePersistError — MUST stay first. Drizzle stringifies failed queries
  // as `Failed query: <sql> params: <values>`, embedding arbitrary parameter
  // text (model names, user messages, error_log rows) that otherwise trips
  // unrelated provider patterns below. First-match-wins, so claim it up front.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.DatabasePersistError,
    match: sub('Failed query:'),
    note: 'Drizzle wrapper around a failed Postgres query / transaction.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ToolCallIdEmbedsThoughtSignature — our own text (`toolCallIdIssue.ts`). A
  // client that only holds the message of the refused request (browser run,
  // `lh` CLI) gets the code back from it.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ToolCallIdEmbedsThoughtSignature,
    match: sub('embedded a Gemini thought signature in it'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ExceededContextWindow
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('maximum context length', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('context length exceeded', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.ExceededContextWindow, match: sub('context_length_exceeded') },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('context window exceeds', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('exceeds the context window', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('prompt is too long', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('input is too long', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('input tokens exceed the configured limit', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('too many input tokens', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('exceeds the maximum number of tokens', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('maximum allowed number of input tokens', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('request too large for model', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('free plan effective context limit reached', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.ExceededContextWindow, match: sub('exceeded max context length') },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('Range of input length should be'),
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('CONTENT_LENGTH_EXCEEDS_THRESHOLD'),
    note: 'kiro/claude-* via openai-compat proxy',
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('content exceeds maximum length of 100KB'),
  },
  { code: AgentRuntimeErrorType.ExceededContextWindow, match: sub('免费API限制模型输入token小于') },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('conversation is too long'),
    note: 'Anthropic suggests /compact when the context overflows',
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('上下文已经全量可用'),
    note: 'proxy gates 1m context — request overflowed the default window',
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub("the model's context length"),
    note: 'OpenAI-style: passed N input + requested M output > context length',
  },
  { code: AgentRuntimeErrorType.ExceededContextWindow, match: sub('input tokens and requested') },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('exceeds system limit'),
    note: 'volcengine: input token count over the account-level system limit',
  },
  {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    match: sub('channel input token limit exceeded'),
    note: 'new-api style relay channel input cap',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // InsufficientQuota — account balance / billing exhausted (long-term)
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('insufficient balance', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('unavailable for free. The paid version'),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('used all available credits') },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('CodingPlan subscription') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('insufficient quota', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('account is suspended due to insufficient balance', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('balance is not enough', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('billing hard limit has been reached', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('prepayment credits are depleted', { caseInsensitive: true }),
    note: 'Google AI Studio prepaid project credits exhausted',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('requires billing to be enabled', { caseInsensitive: true }),
    note: 'Google AI Studio project has no billing account',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('billing is not enabled', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('monthly spending cap', { caseInsensitive: true }),
    note: 'Google AI Studio project spend cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('monthly spending limit', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('monthly usage limit', { caseInsensitive: true }),
    note: 'Ollama Cloud monthly usage cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('credit balance is running low', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('usage credits', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('token quota exceeded', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: {
      kind: 'regex',
      value:
        /^(?!.*(?:per[ -]?minute|\bTPM\b|\b(?:context|input|max|maximum|output)\b)).*token limit reached/is,
    },
    note: 'account token allowance; per-minute, context and output caps are not billing failures',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('usage limit has been reached', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('daily usage limit exceeded', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Subscription weekly limit is exhausted', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('您的Pro 模型配额已用尽'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('exceeded your current quota', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('account overdue', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('please check your unpaid order') },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('Insufficient credits') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('This request requires more credits'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('The free tier of the model has been exhausted'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Free credits temporarily have restricted access'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('The free period of this model ended'),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('user quota is not enough') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('a subscription is required for access'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('this model requires a subscription'),
    note: 'Ollama cloud paid-only model',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('does not have a valid coding plan subscription'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Third-party apps now draw from your extra usage'),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('余额不足或无可用资源包') },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('用户额度不足') },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('预扣费额度失败') },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('请检查 API Key 余额是否充足') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('You exceeded your current quota, please check your plan'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('You exceeded your current token quota'),
    note: 'Moonshot / kimi per-token quota',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub("You've reached your usage limit for this period"),
    note: 'Kimi coding plan usage cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('depleted your monthly included credits'),
    note: 'HuggingFace via newapi',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('reached your session usage limit, upgrade for higher limits'),
    note: 'Ollama cloud per-session cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Weekly usage limit reached'),
    note: 'opencodecodingplan rolling weekly plan cap (resets in N days — not retryable)',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('This model is not available on your current plan'),
    note: 'Pawan.krd plan gating',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('please make sure your account is in good standing'),
    note: 'Aliyun Bailian overdue',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('your current token plan not support model'),
    note: 'MiniMax coding plan',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Monthly request limit exceeded'),
    note: 'LM Studio cloud monthly quota',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Your credit balance is too low to access the Anthropic API'),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('quota exhausted') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Insufficient quota, please purchase a package or open the [overuse-switch]'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Access restricted. Deposit required to unlock premium models'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('You have exceeded the 5-hour usage quota'),
    note: 'Volcengine coding plan rolling quota',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Insufficient account balance'),
    note: 'xiaomimimo zero balance',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('达到使用量上限'),
    note: 'longcat AppId usage cap',
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('Token 额度不足') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('usage limit exceeded (2056)'),
    note: 'MiniMax coding plan token-plan cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Sorry, you have reached the limit of the free model quota'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('has reached the set inference limit'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('chat pre-consumed quota failed, user quota:'),
    note: 'newapi-style proxy',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('token quota is not enough, token remain quota:'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub("exceeded today's quota for model"),
    note: 'ModelScope daily quota',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('glm depleted for the current 5-hour window'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('data error, now time is smaller than order time'),
    note: 'qwen subscription expired',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub(
      'Please check if your API Key balance is sufficient, or if you are using an unverified API Key',
    ),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Prompt tokens limit exceeded:'),
    note: 'OpenRouter monthly key limit',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Exceeded soft user limit per query:'),
    note: 'OpenRouter / vsegpt per-query ceiling',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Key limit exceeded (monthly limit)'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Potentially out of budget'),
    note: 'vsegpt budget rejection',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Credit required. To prevent abuse'),
    note: 'zenmux positive-balance gate',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('has not been priced by the administrator'),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('的价格尚未由管理员配置') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('This IP address is already associated with another free account'),
    note: 'OpenAI free-account IP ban',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('your account balance is insufficient, please recharge'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Your account requires verification before using the API'),
    note: 'freemodel.dev phone verification',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Your balance is used up. Please top up to continue.'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('reached your weekly usage limit', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.InsufficientQuota, match: sub('已达到 Token Plan 用量上限') },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Token Plan usage limit reached'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('The free quota has been exhausted'),
  },

  // Harvested from the UpstreamHttpError / bare-500 residue (2026-09 triage):
  // BYOK proxies phrase balance exhaustion without the `, please recharge` tail
  // that the narrower pattern above requires.
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('account balance is insufficient', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('no credits remaining'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('need pre-deduct'),
    note: 'new-api pre-deduction against an empty balance',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('has an overdue balance'),
    note: 'volcengine / openai-compat overdue account',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('credit limit is insufficient'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('hết credit'),
    note: 'Vietnamese relay: pay-as-you-go wallet empty',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('reached your usage limit for this billing cycle'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('longer than the free tier allows'),
    note: 'anthropic free tier single-request cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('preConsumedQuota'),
    note: 'one-api / new-api pre-consumed quota check',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('run out of credits or need a'),
    note: 'xAI / Grok subscription required',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Not enough credit to cover this request'),
    note: 'OpenRouter max-cost estimate',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('reached your specified workspace API usage limits'),
    note: 'anthropic workspace spend cap',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('any credits or licenses yet'),
    note: 'team seat / credit not purchased yet',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('insufficient_gpt_quota'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('订阅额度不足或未配置订阅'),
    note: 'relay: subscription quota exhausted or unset',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('insufficient credits to make this request'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('余额不足'),
    note: 'relay balance exhausted (Chinese)',
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('No active subscription found for this group'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // RateLimitExceeded — short-window rate limit (transient, retryable)
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('resource exhausted', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('resource has been exhausted', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('rate limit reached', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('rate_limit_exceeded') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('quota exceeded', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('too many requests', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('too many tokens', { caseInsensitive: true }),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('429 status code') },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('Concurrency limit exceeded') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('reached organization TPD rate limit'),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub("exceed your organization's rate limit"),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('tokens per minute (TPM)') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Rate limit exceeded: free-models-'),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('Rate limit exceeded: limit_rpm/') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Key limit exceeded (weekly limit)'),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('BYOK access to') },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('您的账户已达到速率限制') },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('AppChatReverse: Chat failed, 429') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Your plan allows 1 concurrent request'),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('并发请求已达上限') },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('TPM limit reached') },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('您已达到默认总请求数限制') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('concurrency limit exceeded; wait for an active request to finish'),
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Request rate increased too quickly'),
  },
  { code: AgentRuntimeErrorType.RateLimitExceeded, match: sub('Console API returned 429') },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('per-user model TPM limit'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Worker local total request limit reached'),
    note: 'nvidia NIM worker concurrency cap',
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('Rate limit exceeded. Refer to'),
    note: 'upstream points at x-ratelimit-* / retry-after headers',
  },
  {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    match: sub('您已达到总请求数限制'),
    note: 'relay: per-window total request cap (Chinese)',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ProviderServiceUnavailable — 503 / overload (transient)
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('Service temporarily unavailable'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('Upstream service temporarily unavailable'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('This model is currently experiencing high demand'),
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('服务暂时不可用') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('所有供应商暂时不可用') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('当前分组上游负载已饱和') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('当前服务集群负载较高') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('该模型当前访问量过大') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('当前为整点高峰时段') },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('System is too busy now. Please try again later.'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('are cooling down via provider'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('The service may be temporarily overloaded, please try again later'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('All credentials for model'),
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('没有可用的内网节点') },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('<title>503 Service Temporarily Unavailable</title>'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('<title>502 Bad Gateway</title>'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('503 status code (no body)'),
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('526 <!DOCTYPE html>') },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('Our servers are currently overloaded'),
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('system cpu overloaded') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('system disk overloaded') },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('unknown error in the model inference server'),
    note: 'ppio opaque inference error',
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('已被所有启用端点禁用'),
    note: 'lconai model disabled on every endpoint',
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('502 status code') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('502: Bad gateway') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('502 <!DOCTYPE html>') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('503 Gateway Error') },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('503 "Service Unavailable"'),
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('Hệ thống đang bận'),
    note: 'Vietnamese proxy: system busy, retry shortly',
  },
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('Vision is temporarily unavailable. Send text-only requests for now.'),
  },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('服务器问题调试中') },
  { code: AgentRuntimeErrorType.ProviderServiceUnavailable, match: sub('undergoing an upgrade') },

  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('provider temporarily unavailable. Error id:'),
    note: 'Aggregator proxies wrap a transient upstream outage in a bare 500.',
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    match: sub('is temporarily at capacity'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // RemoteMediaDownloadTimeout — provider-side remote media fetch
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadTimeout,
    match: sub('Unable to download content from the provided URL before the timeout', {
      caseInsensitive: true,
    }),
    note: 'OpenAI-compatible remote media fetch timed out before inference.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // RemoteMediaDownloadFailed — the provider cannot fetch the URL, or takes no
  // URL at all. The same URL fails again; inlining the media is what helps.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('Failed to download image from', { caseInsensitive: true }),
    note: 'DeepSeek: ".messages[N].content[M]: Failed to download image from <url>".',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: { kind: 'regex', value: /HTTPS URL\b.*\bdata:image\b/i },
    note: 'Relays that refuse the image URL and ask for a safe HTTPS URL or a small data:image payload.',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('Remote image URLs are not supported'),
    note: 'refuseless / moha: images must be sent inline.',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('image URLs are not currently supported'),
    note: 'Ollama cloud requires base64',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('unsupported image_url scheme'),
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('Не удалось безопасно загрузить изображение'),
    note: 'Russian relay: could not safely load the image',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('Failed to download multimodal content'),
    note: 'Qwen',
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: { kind: 'regex', value: /failed to download file\b/i },
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('failed to download or process media content', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    match: sub('Unable to download the file. Please verify the URL and try again.'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ProviderNetworkError — connection / timeout
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('ETIMEDOUT') },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('Request timed out') },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('request to http://') },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('request to https://') },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('self-signed certificate') },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('Network connection lost') },
  {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    // OpenAI/Anthropic SDK APIConnectionError wrapper — the underlying
    // ECONNREFUSED / socket failure is buried in the nested cause, only the
    // generic "Connection error." surfaces on the top-level message.
    match: sub('Connection error.'),
  },
  { code: AgentRuntimeErrorType.ProviderNetworkError, match: sub('fetch failed') },

  // ─────────────────────────────────────────────────────────────────────────
  // StateStoreReadError — a state-store READ failed: either a blocking read
  // (XREAD / BLPOP) aborted because the caller disconnected, or the operation's
  // agent state could not be loaded. Must precede StateStorePersistError so the
  // write-side bucket doesn't claim it.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.StateStoreReadError,
    match: sub('ERR caller gone'),
    note: 'Upstash aborts the in-flight blocking read (XREAD/BLPOP) when the originating request is already gone.',
  },
  {
    code: AgentRuntimeErrorType.StateStoreReadError,
    match: sub('Agent state not found for operation'),
    note: 'coordinator.loadAgentState() returned null — the operation state was evicted/cleaned up before this read.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // StateStorePersistError — Redis / Upstash agent-state store (NOT the LLM
  // provider). ioredis aborts, request-size cap, suspended DB, readonly upgrade
  // window. Write / connection-level drops.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.StateStorePersistError,
    match: sub('Command aborted due to connection close'),
    note: 'ioredis aborts queued commands when the Upstash connection drops.',
  },
  {
    code: AgentRuntimeErrorType.StateStorePersistError,
    match: sub('max request size exceeded'),
  },
  {
    code: AgentRuntimeErrorType.StateStorePersistError,
    match: sub('database has been suspended'),
  },
  {
    code: AgentRuntimeErrorType.StateStorePersistError,
    match: sub('READONLY Writes are temporarily rejected'),
    note: 'Upstash rejects writes against the read-only replica during a server upgrade.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // NoAvailableChannel — router / proxy has no upstream
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('No available accounts') },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('All available accounts exhausted'),
  },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('No endpoints found') },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('No allowed providers are available'),
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('No endpoints available matching your guardrail'),
  },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('no available channels for model') },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('No available channel for model') },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('no channel available for model') },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('无可用渠道') },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('All upstream channels are currently unavailable'),
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('No accounts in current group support model'),
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('No available keys in pool'),
    note: 'newapi key pool exhausted',
  },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('no_valid_channel_error') },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('The channel selected by channel affinity has been disabled'),
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('ratio or price is not configured'),
  },
  { code: AgentRuntimeErrorType.NoAvailableChannel, match: sub('倍率或价格未配置') },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('upstream rejected the request payload'),
    note: 'freethe routing short-circuit',
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('"code":"NOT_FOUND","msg":"route not found"'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('暂无可用凭证'),
    note: 'relay has no usable credential left',
  },
  {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    match: sub('No available Gemini accounts'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ModelNotFound
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: { kind: 'regex', value: /(?<!Working directory )does not exist/ },
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('Model not found, inaccessible, and/or not deployed'),
  },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('The requested model is not supported') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('已下线，请切换到') },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('Not found the model'),
    note: 'moonshot',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('is no longer available as a free model'),
  },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('is not a valid model ID') },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('reached its end of life on'),
    note: 'newapi-style 410 Gone',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('is not allowed on this server'),
    note: 'ollama allow-list rejects the requested model',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('Publisher Model'),
    note: 'Vertex: publisher model path not found',
  },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('你请求的模型') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('不存在或未上线') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('has no provider supported') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('model identifier is invalid') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('Incorrect model ID') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('not available for integrator') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('is not available. Please use') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('The requested model is not available') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('Requested model is not valid') },
  { code: AgentRuntimeErrorType.ModelNotFound, match: sub('invalid params, unknown model') },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('Unknown Model, please check the model code'),
  },

  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('is not supported by any configured account'),
    note: 'Router/aggregator has no account able to serve the requested model.',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('is no longer available to new users'),
    note: 'Gemini retires a model for accounts that never called it before.',
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('was not found or your project does not have access'),
    note: 'Vertex publisher model not enabled for the project',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('Invalid model. Please select a different model'),
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub("Unknown model '"),
    note: 'relay rejects an unknown model id',
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: sub('has been retired and is no longer available'),
  },
  {
    code: AgentRuntimeErrorType.ModelNotFound,
    match: { kind: 'regex', value: /Requested model .+ not supported/ },
    note: 'openai-compat relay: requested model not served. Keeps the `Requested model` discriminator so generic `... is not supported` parameter rejections in the same JSON envelope stay out.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // InvalidVertexCredentials
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.InvalidVertexCredentials,
    match: sub('Authentication is not set up. Please provide either a project and location'),
    note: '@google/genai Vertex setup error: missing project/location or ADC credentials.',
    provider: 'vertexai',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // InvalidProviderAPIKey
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.InvalidProviderAPIKey, match: sub('Invalid token (request id:') },
  { code: AgentRuntimeErrorType.InvalidProviderAPIKey, match: sub('您多次使用无效令牌') },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('You have used invalid tokens multiple times, please wait'),
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('auth_unavailable: no auth available'),
    note: 'cliproxyapi credential removed',
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('API key was reported as leaked'),
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('API key expired. Please renew the API key'),
  },
  { code: AgentRuntimeErrorType.InvalidProviderAPIKey, match: sub('API key is disabled.') },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('This API key has been suspended.'),
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('API Key not found. Please pass a valid API key'),
  },
  { code: AgentRuntimeErrorType.InvalidProviderAPIKey, match: sub('this key is not enabled') },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('invalid_api_key', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('invalidapikey', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('No active credentials for provider'),
  },

  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('bound service account is deleted or disabled'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('Request had invalid authentication credentials'),
    note: 'Google: expected OAuth2 token / valid key',
  },
  {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    match: sub('API key 已过期'),
    note: 'relay: key expired (Chinese)',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // InvalidGithubToken / InvalidGithubCopilotToken
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.InvalidGithubToken,
    match: sub('Invalid GitHub Personal Access Token'),
  },
  {
    code: AgentRuntimeErrorType.InvalidGithubCopilotToken,
    match: sub('No GitHub Copilot subscription or access denied'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // InvalidBedrockCredentials
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.InvalidBedrockCredentials,
    match: sub('The request signature we calculated does not match'),
    note: 'AWS SigV4 mismatch',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // PermissionDenied
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('Your project has been denied access'),
  },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('This token has no access to model') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('该令牌无权访问模型') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('您的 IP 不在令牌允许访问的列表中') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('User has been banned') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('not available for trial users') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('403 Forbidden') },
  { code: AgentRuntimeErrorType.PermissionDenied, match: sub('403 | Forbidden') },
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('You have no permission to access this resource'),
  },
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('Access denied due to Virtual Network'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('Permission denied: Consumer '),
    note: 'Google: api_key consumer suspended. Scoped to the consumer wording so `account has been suspended` still reaches AccountDeactivated below.',
  },
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('Access to model denied'),
    note: 'qwen / bailian: account not eligible for the model',
  },
  {
    code: AgentRuntimeErrorType.PermissionDenied,
    match: sub('requires explicit opt in'),
    note: 'region-hosted model needs an explicit account opt-in',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // AccountDeactivated
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.AccountDeactivated,
    match: sub('account has been deactivated', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.AccountDeactivated,
    match: sub('account has been suspended', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.AccountDeactivated,
    match: sub('account has been disabled', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.AccountDeactivated,
    match: sub('account is disabled', { caseInsensitive: true }),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // CapabilityNotSupported
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.CapabilityNotSupported, match: sub('not implemented') },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('Image inference is not supported on this endpoint'),
  },
  { code: AgentRuntimeErrorType.CapabilityNotSupported, match: sub('不支持SSE调用方式') },
  { code: AgentRuntimeErrorType.CapabilityNotSupported, match: sub('The model is not a VLM') },
  { code: AgentRuntimeErrorType.CapabilityNotSupported, match: sub('is not a multimodal model') },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('Function call is not supported for this model'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('`tool calling` is not supported with this model'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('This model does not support assistant message prefill'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('Tools are only supported on chat models'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('Only google search tool and maps imagery grounding tool is supported'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('--enable-auto-tool-choice and --tool-call-parser to be set'),
    note: 'self-hosted vLLM missing tool-call flags',
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('does not support tool calling.'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('The model rejected this request. It may not support the input you sent'),
  },

  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('only available through the Batch API'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('不支持请求中的能力'),
    note: 'Chinese aggregators reject unsupported image / PDF / tools / thinking capabilities.',
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('does not support tools'),
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('does not support the coding plan feature'),
    note: 'volcengine coding-plan model mismatch',
  },
  {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    match: sub('Reasoning is mandatory for this endpoint'),
    note: 'OpenRouter reasoning-only endpoint',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ContentModeration
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('violation of provider Terms Of Service'),
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('Content violates usage guidelines'),
  },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('Attention Required! | Cloudflare') },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('Sorry, you have been blocked') },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('抱歉，您所输入的内容含有违规信息') },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('Content Exists Risk'),
    note: 'DeepSeek',
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('Input data may contain inappropriate content'),
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('Your request contains prohibited content'),
    note: 'Anthropic',
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('DataInspectionFailed: Input text data may contain inappropriate content'),
    note: 'Aliyun',
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('This content was flagged for possible cybersecurity risk'),
    note: 'OpenAI Trusted Access',
  },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('output new_sensitive (1027)'),
    note: 'MiniMax',
  },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('sensitive_words_detected') },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('sensitive words detected') },
  { code: AgentRuntimeErrorType.ContentModeration, match: sub('请勿发送探测请求') },
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('Output data may contain inappropriate content'),
    note: 'sensenova output-side',
  },

  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('data_inspection_failed'),
    note: 'Alibaba/Qwen content-safety rejection, delivered as a JSON error code.',
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.ContentModeration,
    match: sub('rejected by content moderation'),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // RequestBodyTooLarge — serialized request exceeded an upstream body limit
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.RequestBodyTooLarge,
    match: { kind: 'regex', value: /failed to buffer (?:the )?request body/i },
    note: 'Observed from DeepSeek Anthropic-compatible HTTP 413 responses.',
  },
  {
    code: AgentRuntimeErrorType.RequestBodyTooLarge,
    match: sub('Request body too large for', { caseInsensitive: true }),
  },
  {
    code: AgentRuntimeErrorType.RequestBodyTooLarge,
    match: sub('413 Request Entity Too Large', { caseInsensitive: true }),
  },

  // ─────────────────────────────────────────────────────────────────────────
  // ExceededImageLimit — per-request image count limit of a channel.
  // Match only the fixed wording, never the count: the cap differs by model
  // and has changed over time, so the number in the message is not stable.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ExceededImageLimit,
    match: sub('Exceeded maximum number of images', { caseInsensitive: true }),
    note: 'Azure OpenAI Responses API: "Exceeded maximum number of images (<limit>) allowed in the request."',
  },
  {
    code: AgentRuntimeErrorType.ExceededImageLimit,
    match: sub('Too many images in request', { caseInsensitive: true }),
    note: 'Azure OpenAI Chat Completions: "Too many images in request: <count>, maximum allowed: <limit>."',
  },

  // Further provider wordings, grouped by code. After the sections above so their narrower rules
  // win, and before the generic request / gateway / HTTP buckets below.
  ...PROVIDER_WORDING_PATTERNS,

  // ─────────────────────────────────────────────────────────────────────────
  // InvalidRequestFormat — provider rejected as malformed
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('text content blocks must be non-empty'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub("'tools' : maximum number of items"),
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('无效的请求') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('未正常接收到prompt参数') },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Expecting property name enclosed in double quotes'),
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Expecting value:') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub("Expecting ',' delimiter:") },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Unterminated string starting at'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Expected string, received null'),
    note: 'Zod: model returned null in tool call',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('parameter of the code model must be in JSON format'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub("Invalid value: ''. Supported values are: 'apply_patch_call'"),
    note: 'non-spec-compliant openai-compat proxy',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub("'/required': got null, want array"),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Last message must be from user'),
    note: 'Jina embeddings chat-format mismatch',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('function call turn comes immediately after a user turn'),
    note: 'Gemini tool-call ordering',
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Invalid image URL: ') },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('model should be in provider/model format'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('AiError: AiError: Invalid input'),
    note: 'Cloudflare AI Workers opaque validation',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Unsupported parameter: safety_identifier'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('(type=extra_forbidden)'),
    note: 'strict pydantic proxies reject extra fields',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('invalid function arguments json string'),
    note: 'MiniMax 2013',
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('fail to decode image config') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('图片输入格式/解析错误') },
  // Gemini schema bridge bugs from third-party openai-compat proxies that forward
  // `parameters` without converting JSON Schema → Google Schema. Upstream proxy
  // bugs, not harness bugs.
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('For schema with properties, schema type should be OBJECT'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('specified incorrect schema type field'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub("didn't specify the schema type field"),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Proto field is not repeating, cannot start list'),
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Unknown name "definitions"') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub("function_response.response' (") },
  // Malformed-request rejections harvested from the UpstreamHttpError fallback
  // bucket. Mix of upstream-proxy quirks and request-shape rejections; a few may
  // also surface harness request-building bugs (negative max_tokens, illegal
  // content-block type) — classifying keeps them visible under a precise code
  // instead of the bare HTTP fallback.
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('参数非法，取值范围') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('参数错误超过') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Param Incorrect') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('tokenization failed') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('invalid image detail') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub("invalid 'parameters' schema") },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub("can't find closing '}'") },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Unsupported parameter(s):') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('messages parameter is illegal') },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('GenerateContentRequest proto is invalid'),
    note: 'Gemini: malformed function_response / content in request',
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('max_tokens must be at least') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Yêu cầu không hợp lệ') },
  // More malformed/oversized-request rejections harvested from the
  // UpstreamHttpError residue — provider-side validation + custom-proxy schema
  // bridges, all upstream-side.
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('allowed: adaptive, disabled') },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('invalid thinking: only type=enabled'),
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('Request contains an invalid argument'),
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub("Input should be 'enabled'") },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('参数非法。请检查文档') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('"code":"BAD_REQUEST') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('Field required') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('invalid image detail') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('field MaxTokens invalid') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('field ReasoningEffort invalid') },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('request validation errors') },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub('function_declarations'),
    note: 'custom gemini proxies mangle tool schema; lobehub-native schema bug fixed in #14740',
  },
  {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    match: sub(
      'The request is invalid for this endpoint. Check your model name, messages, tools, and parameters.',
    ),
  },
  { code: AgentRuntimeErrorType.InvalidRequestFormat, match: sub('422 status code (no body)') },

  // ─────────────────────────────────────────────────────────────────────────
  // UserConfigError
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('OPENAI_API_VERSION environment variable is missing'),
    note: 'Azure OpenAI missing api-version',
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('All providers have been ignored. To change your default ignored providers'),
    note: 'OpenRouter privacy settings',
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('OpenAI API is only accessible over HTTPS'),
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub("endpoint 'v1/responses' not provided"),
    note: 'proxy missing Responses API',
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('Invalid URL (POST /v1/v1beta'),
    note: 'user pasted /v1/ prefix into Gemini config',
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('is not allowed for this virtual key'),
  },
  // Endpoint / base-URL misconfiguration: upstream returns a routing 404 for a
  // path the user's proxy config never exposed.
  { code: AgentRuntimeErrorType.UserConfigError, match: sub('page not found') },
  { code: AgentRuntimeErrorType.UserConfigError, match: sub('No route for that URI') },
  { code: AgentRuntimeErrorType.UserConfigError, match: sub('url.not_found') },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('OpenAIException - {"detail":"Not Found"}'),
  },

  // Harvested from the 2026-09 production residue.
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('anthropic-workspace-id is required'),
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('This host has been retired'),
    note: 'upstream moved; user must repoint baseURL',
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('Replit AI Integrations is not configured'),
  },
  {
    code: AgentRuntimeErrorType.UserConfigError,
    match: sub('The product is not activated'),
    note: 'qwen: product not activated on the account',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // UpstreamGatewayError — proxy / gateway-layer failure (openresty, litellm,
  // HTML error bodies, Cloudflare 525). Distinct from the provider's own
  // service; usually transient. Split out of the ProviderBizError catch-all.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.UpstreamGatewayError,
    match: sub('<center>openresty</center>'),
    note: 'user-configured proxy returning HTML',
  },
  { code: AgentRuntimeErrorType.UpstreamGatewayError, match: sub('litellm.') },
  { code: AgentRuntimeErrorType.UpstreamGatewayError, match: sub('403 <!DOCTYPE html>') },
  { code: AgentRuntimeErrorType.UpstreamGatewayError, match: sub('404 <!DOCTYPE html>') },
  {
    code: AgentRuntimeErrorType.UpstreamGatewayError,
    match: sub('525 <!DOCTYPE html>'),
    note: 'Cloudflare 525 SSL handshake',
  },
  {
    code: AgentRuntimeErrorType.UpstreamGatewayError,
    match: sub('<!doctype html', { caseInsensitive: true }),
    note: 'bare HTML error body from a proxy/gateway (no status prefix)',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // UpstreamMalformedResponse — provider returned a malformed / unparseable
  // payload (Go re-marshal failure, bad tool-call JSON, upstream Python
  // TypeError). Not retryable. Split out of ProviderBizError.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    match: sub('failed to marshal request body to JSON'),
    note: 'upstream Go gateway re-marshal failure on non-UTF-8 / lone-surrogate bytes',
  },
  {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    match: sub('lone leading surrogate'),
    note: 'invalid conversation JSON: lone surrogate in tool-call output',
  },
  {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    match: sub("Internal server error: unhashable type: '"),
    note: 'nvidia / nvidia_custom upstream Python TypeError',
  },
  {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    match: sub('Failed to parse fc related info to json format'),
    note: 'internlm tool-call parser failure',
  },
  {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    match: sub('codewhisperer#ValidationException'),
    note: 'kiro / AWS CodeWhisperer proxy malformed payload',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // UpstreamHttpError — bare upstream HTTP error with no further context.
  // Split out of ProviderBizError. (400 / 422 here are candidates for a future
  // `request`-category split; tracked separately.)
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.UpstreamHttpError, match: sub('400 status code') },
  { code: AgentRuntimeErrorType.UpstreamHttpError, match: sub('403 status code') },
  { code: AgentRuntimeErrorType.UpstreamHttpError, match: sub('404 status code') },

  // ─────────────────────────────────────────────────────────────────────────
  // Connection failures of a model request, in the words of Node and undici.
  // Sits after every section that names a cause, and before the generic wrappers
  // that may quote one ("upstream error: do request failed: … ECONNRESET").
  // ─────────────────────────────────────────────────────────────────────────
  ...MODEL_CONNECTION_PATTERNS,

  // ─────────────────────────────────────────────────────────────────────────
  // ProviderBizError — generic upstream wrappers that don't fit elsewhere. The
  // final provider catch-all; `refineErrorCode` + the HTTP-status fallback try
  // to reclassify these into a more specific code before this bucket is kept.
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('Upstream request failed') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('Provider returned error') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('bad_response_status_code') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('bad response status code') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('convert_request_failed') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('failed to parse request') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('upstream error: do request failed') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('Internal Server Error (ref:') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('410 status code (no body)') },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('402 status code') },
  {
    code: AgentRuntimeErrorType.ProviderBizError,
    match: sub('[upstream:/v1/messages] Upstream returned HTTP'),
  },
  { code: AgentRuntimeErrorType.ProviderBizError, match: sub('上游请求参数无效') },

  // ─────────────────────────────────────────────────────────────────────────
  // ContextEnginePipelineError — a context-engine pipeline processor crashed.
  // Sits before the generic JS-crash fallbacks so "Processor [X] execution
  // failed: Cannot read properties …" is attributed to the pipeline, not the
  // raw TypeError below.
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.ContextEnginePipelineError,
    match: sub('Processor ['),
    note: 'context-engine PipelineError: `Processor [<name>] execution failed`.',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // HarnessJsonParseError — a `JSON.parse` inside the harness threw. Sits after
  // every provider section so an upstream body that merely quotes a JSON parse
  // failure is claimed by its provider pattern first, and before the
  // AgentRuntimeError fallbacks so this class keeps its own code instead of
  // dissolving into the generic crash bucket.
  //
  // V8 phrases every JSON.parse failure one of two ways, so these two patterns
  // cover the whole family: "Bad escaped character in JSON at position N",
  // "Unterminated string in JSON at position N", "Unexpected token 'x', … is
  // not valid JSON", "Expected ',' or '}' after property value in JSON at
  // position N" — and the position-less "Unexpected end of JSON input".
  // ─────────────────────────────────────────────────────────────────────────
  {
    code: AgentRuntimeErrorType.HarnessJsonParseError,
    match: sub(' in JSON at position '),
    note: 'V8 JSON.parse SyntaxError carrying a byte offset.',
  },
  {
    code: AgentRuntimeErrorType.HarnessJsonParseError,
    match: sub('Unexpected end of JSON input'),
    note: 'V8 JSON.parse SyntaxError on a truncated payload (no offset).',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // AgentRuntimeError — harness-side JS runtime crashes (V8 TypeError /
  // RangeError). Our bugs, not upstream provider errors, so they stay LAST: a
  // more specific provider/harness pattern above wins first, and only genuine
  // bare crashes fall through to here.
  // ─────────────────────────────────────────────────────────────────────────
  { code: AgentRuntimeErrorType.AgentRuntimeError, match: sub('is not a function') },
  { code: AgentRuntimeErrorType.AgentRuntimeError, match: sub('Cannot read properties of') },
  { code: AgentRuntimeErrorType.AgentRuntimeError, match: sub('Maximum call stack size exceeded') },
  {
    code: AgentRuntimeErrorType.AgentRuntimeError,
    match: sub('[object Object]'),
    note: 'harness stringified an error object instead of extracting its message',
  },
];
