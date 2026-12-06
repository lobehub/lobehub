import { AgentRuntimeErrorType } from '@lobechat/types';

import { type ErrorPattern, sub } from './shared';

/**
 * InsufficientQuota — account balance / billing exhausted (long-term).
 * Extracted from the pattern registry so the registry file stays within the
 * 1200-line source limit; matching order is preserved by concatenation.
 */
export const INSUFFICIENT_QUOTA_PATTERNS: ErrorPattern[] = [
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
  // New API (QuantumNous/new-api) billing gate — English defaults plus the
  // OpenAI-compatible endpoint's `insufficient_user_quota` error code.
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Insufficient user quota, remaining quota:'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('Not enough quota to pre-consume for this request:'),
  },
  {
    code: AgentRuntimeErrorType.InsufficientQuota,
    match: sub('insufficient_user_quota'),
    note: 'new-api relay',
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
];
