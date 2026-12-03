import { SHARE_VISITOR_MAX_FILE_SIZE, SHARE_VISITOR_MAX_FILES_PER_TURN } from '@lobechat/const';
import { ABANDONED_OPERATION_ERROR_PREFIX } from '@lobechat/const/goal';
import { classifyCliQuotaMessage, getHeteroErrorSpec } from '@lobechat/heterogeneous-agents/errors';
import { formatErrorRef, getErrorCodeSpec } from '@lobechat/model-runtime/errors';
import type {
  ChannelReplyErrorAction,
  ChannelReplyErrorDetail,
  ChannelReplyFailureKind,
  ChatErrorDispatchContext,
  ChatMessageError,
} from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';

import { sanitizeVisitorError } from '@/database/models/message/visitor';
import type {
  ChannelReplyErrorDraft,
  ChannelReplyErrorFacts,
} from '@/database/repositories/channel';

/**
 * The device-side watchdog's error type for a CLI Agent that stopped producing output. Spelled
 * out here so the card handles it before every runtime ships the type.
 */
export const HETERO_AGENT_SILENCE_TIMEOUT = 'HeteroAgentSilenceTimeout';

/** Why a reply failed; each kind is described on the type. */
export type { ChannelReplyFailureKind } from '@lobechat/types';

/**
 * A failure message that says the connection itself broke: Node socket codes, undici's
 * "fetch failed", and how CLIs word it (Claude Code: "Connection dropped (ECONNRESET). Check the
 * proxy set in https_proxy", "Connection error."; Codex: "stream disconnected").
 */
const NETWORK_ERROR =
  /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b|connection (?:dropped|reset|refused|error)|socket hang up|fetch failed|network error|stream disconnected|unable to connect|https?_proxy/i;

export const isNetworkErrorMessage = (message: string | null | undefined) =>
  !!message && NETWORK_ERROR.test(message);

const DEVICE_ERROR_TYPES = new Set<string>([
  ChatErrorType.DeviceGatewayNotConfigured,
  ChatErrorType.ShareHeteroDeviceUnavailable,
]);

/**
 * Content-safety refusals the error table does not file under `safety`: `ProviderContentPolicyViolation`
 * (filed under `provider`) from adapters such as Gemini's `SAFETY` finish, and
 * `ProviderContentModeration[Warning]` and the model cooldowns from LobeHub's own moderation,
 * which the table does not list.
 */
const CONTENT_MODERATION_TYPE = /ContentModeration|ContentPolicy/;

export const classifyReplyFailure = (facts: ChannelReplyErrorFacts): ChannelReplyFailureKind => {
  const type = facts.operation?.error?.type;
  const message = facts.operation?.error?.message;
  // Checked first: no run, retry or other device helps until the Agent's owner allows it.
  if (facts.job.blockedCode === 'access_denied') return 'access_denied';
  if (type === ChatErrorType.ShareHeterogeneousAgentUnsupported) return 'access_required';
  // Checked before `dispatch`: a share limit refuses the run before it takes its input, and
  // "could not start" would hide that only the creator's limit can change the outcome.
  if (type === ChatErrorType.ShareSpendLimitExceeded) return 'share_spend_limit';
  if (type === ChatErrorType.ShareFundingExhausted) return 'share_funding';
  if (type === ChatErrorType.ShareMessageLimitExceeded) return 'share_message_limit';
  if (type === ChatErrorType.SharePromptTooLong) return 'share_prompt_too_long';
  if (type === ChatErrorType.ShareAttachmentTooLarge) return 'share_attachment_too_large';
  if (type === ChatErrorType.ShareFileStorageExceeded) return 'share_file_storage';
  if (type && DEVICE_ERROR_TYPES.has(type)) return 'device';
  if (type && (getErrorCodeSpec(type)?.category === 'safety' || CONTENT_MODERATION_TYPE.test(type)))
    return 'content_moderation';
  if (type === HETERO_AGENT_SILENCE_TIMEOUT) return 'silence';
  const quota = classifyCliQuotaMessage(message);
  if (quota) return quota.kind === 'credit_limit' ? 'quota_credit' : 'quota_usage';
  if (
    facts.operation?.status === 'abandoned' ||
    message?.trim().startsWith(ABANDONED_OPERATION_ERROR_PREFIX)
  )
    return 'watchdog';
  if (!facts.job.acceptedAt) return 'dispatch';
  // After `dispatch`: a run that never started failed on the server's side, not on a network the
  // person can fix.
  if (isNetworkErrorMessage(message)) return 'network';
  if (facts.operation?.status === 'done') return 'no_reply';
  return 'generic';
};

/** A run that took its input left a conversation behind that `resume` can continue. */
export const canResumeReply = (facts: ChannelReplyErrorFacts) =>
  !!facts.job.topicId && !!facts.job.acceptedAt;

const dispatchContext = (facts: ChannelReplyErrorFacts): ChatErrorDispatchContext | undefined => {
  if (facts.share) return undefined;
  const body = facts.operation?.error?.body as { dispatch?: unknown } | undefined;
  const dispatch = body?.dispatch;
  if (!dispatch || typeof dispatch !== 'object') return undefined;
  return dispatch as ChatErrorDispatchContext;
};

const isNoBoundDeviceFailure = (facts: ChannelReplyErrorFacts): boolean =>
  !facts.share && facts.operation?.error?.message === 'No bound device for hetero agent';

/** The next steps the server can carry out for this failure, best first. */
export const replyFailureActions = (
  kind: ChannelReplyFailureKind,
  facts: ChannelReplyErrorFacts,
): ChannelReplyErrorAction[] => {
  const resume = canResumeReply(facts);
  const dispatch = dispatchContext(facts);
  const actions: ChannelReplyErrorAction[] = (() => {
    if (
      isNoBoundDeviceFailure(facts) ||
      (dispatch?.stage === 'sandbox_spawn' && dispatch.missingCredential)
    ) {
      return ['switch_device', 'retry'];
    }
    switch (kind) {
      case 'device': {
        return ['retry', 'switch_device'];
      }
      case 'quota_credit': {
        return ['switch_device', 'retry'];
      }
      case 'quota_usage': {
        return resume ? ['resume', 'switch_device'] : ['retry', 'switch_device'];
      }
      case 'dispatch': {
        return ['retry'];
      }
      // Once the network is back the same conversation can carry on; another device sidesteps one
      // whose network or proxy stays broken.
      case 'network': {
        const again: ChannelReplyErrorAction[] = resume ? ['resume', 'retry'] : ['retry'];
        return facts.deviceId ? [...again, 'switch_device'] : again;
      }
      // Only the Agent's owner can lift it: ask them. Their answer runs the reply again.
      case 'access_denied':
      case 'access_required': {
        return ['request_access'];
      }
      // Resuming or retrying runs into the same limit until its creator lifts it or, for the
      // share's funds, someone tips it. The same request meets the same content filter: change
      // it, or hand it to another Agent.
      // A message too long or carrying too many files is refused again as is: the visitor
      // changes it and sends it again.
      case 'content_moderation':
      case 'share_attachment_too_large':
      case 'share_file_storage':
      case 'share_funding':
      case 'share_message_limit':
      case 'share_prompt_too_long':
      case 'share_spend_limit': {
        return [];
      }
      default: {
        return resume ? ['resume', 'retry'] : ['retry'];
      }
    }
  })();
  // A shared Agent's visitor cannot choose its owner's device.
  return facts.share ? actions.filter((action) => action !== 'switch_device') : actions;
};

/** The per-message attachment limits a share refusal names. */
const SHARE_FILES = SHARE_VISITOR_MAX_FILES_PER_TURN;
const SHARE_FILE_MB = SHARE_VISITOR_MAX_FILE_SIZE / 1024 / 1024;

type Copy = Record<
  ChannelReplyFailureKind,
  (name: string, started: boolean, onDevice: boolean) => string
>;

const ZH: Copy = {
  access_denied: (name) => `${name} 的主人拒绝了你的使用申请，这次没有回复。可以再次申请。`,
  access_required: (name) => `${name} 需要主人授权后才能使用。申请后，主人同意即可继续。`,
  content_moderation: (name) =>
    `${name} 的回复被模型的内容安全策略拦截了。调整请求内容后重新发送，或换一个 Agent 接力。`,
  device: (name, started) =>
    started
      ? `${name} 所在的设备断开了，回复没能完成。`
      : `连不上 ${name} 所在的设备，回复没能开始。`,
  dispatch: (name) => `${name} 的回复没能启动。`,
  generic: (name) => `${name} 的回复中途出错，没能完成。`,
  network: (name, _started, onDevice) =>
    onDevice
      ? `${name} 所在设备的网络连接断开了，回复没能完成。请检查这台设备的网络和代理设置后重试。`
      : `${name} 的网络连接断开了，回复没能完成。可以稍后重试。`,
  no_reply: (name) => `${name} 运行结束了，但没有写出回复。`,
  quota_credit: (name) => `${name} 使用的账号额度已用完，需要充值或换一台设备。`,
  quota_usage: (name) => `${name} 使用的账号已达到用量上限，额度重置后可以继续。`,
  share_attachment_too_large: (name) =>
    `发给 ${name} 的一条消息最多带 ${SHARE_FILES} 个文件，每个不超过 ${SHARE_FILE_MB} MB，这次没有回复。请减少附件后重新发送。`,
  share_file_storage: (name) =>
    `${name} 的附件空间已满，这次没有回复。可以不带附件发送，或请创建者提高上限。`,
  share_funding: (name) => `${name} 的访客额度已用完，这次没有回复。打赏后即可继续使用。`,
  share_message_limit: (name) =>
    `发给 ${name} 的消息已达到创建者设置的上限，这次没有回复。需要创建者提高上限才能继续。`,
  share_prompt_too_long: (name) =>
    `这条消息超出了 ${name} 允许的长度，这次没有回复。请缩短后重新发送。`,
  share_spend_limit: (name) =>
    `${name} 已用完这个分享的用量额度，这次没有回复。需要创建者提高额度才能继续。`,
  silence: (name) => `${name} 在设备上长时间没有任何输出，这次回复被中止了。`,
  watchdog: (name) => `${name} 长时间没有进展，这次回复被系统中止了。`,
};

const EN: Copy = {
  access_denied: (name) =>
    `${name}'s owner declined your request to use it, so it did not reply. You can ask again.`,
  access_required: (name) =>
    `${name} needs its owner's permission before you can use it. Ask for access; it continues once they allow it.`,
  content_moderation: (name) =>
    `${name}'s reply was blocked by the model's content policy. Rephrase the request and send it again, or hand it to another Agent.`,
  device: (name, started) =>
    started
      ? `${name}'s device disconnected, so the reply could not finish.`
      : `${name}'s device could not be reached, so the reply did not start.`,
  dispatch: (name) => `${name}'s reply could not start.`,
  generic: (name) => `${name} ran into an error and could not finish this reply.`,
  network: (name, _started, onDevice) =>
    onDevice
      ? `${name}'s device lost its network connection, so the reply could not finish. Check that device's network and proxy settings, then try again.`
      : `${name} lost its network connection, so the reply could not finish. Try again in a moment.`,
  no_reply: (name) => `${name} finished running without writing a reply.`,
  quota_credit: (name) => `${name}'s account is out of credits; top it up or use another device.`,
  quota_usage: (name) => `${name}'s account hit its usage limit; you can continue once it resets.`,
  share_attachment_too_large: (name) =>
    `A message to ${name} can carry up to ${SHARE_FILES} files of up to ${SHARE_FILE_MB} MB each, so it did not reply. Remove some attachments and send it again.`,
  share_file_storage: (name) =>
    `${name} has no room for more attachments, so it did not reply. Send your message without files, or ask its creator to raise the limit.`,
  share_funding: (name) =>
    `${name} has used up the funds for visitor replies, so it did not reply. A tip lets it continue.`,
  share_message_limit: (name) =>
    `Messages to ${name} reached the limit its creator set, so it did not reply. Its creator needs to raise the limit.`,
  share_prompt_too_long: (name) =>
    `This message is longer than ${name} accepts, so it did not reply. Shorten it and send it again.`,
  share_spend_limit: (name) =>
    `${name} used up the usage this share allows, so it did not reply. Its creator needs to raise the limit.`,
  silence: (name) => `${name} went silent on its device for too long, so this reply was stopped.`,
  watchdog: (name) => `${name} stopped making progress, so the system ended this reply.`,
};

/** Chinese copy for a Chinese locale, English for everything else. */
export const isChineseLocale = (locale: string) => locale.toLowerCase().startsWith('zh');

/**
 * The raw failure as the card shows it under "details". A shared Agent runs under its owner's
 * credentials, so a shared card never persists that text: it takes the share page's projection
 * (`sanitizeVisitorError`), the same one `view.ts` reapplies when it hands the card to a reader —
 * the stored card is read by every member of the Channel, not only by the share's visitor.
 */
const visibleError = (facts: ChannelReplyErrorFacts) => {
  const raw = facts.operation?.error;
  if (!raw?.message && !raw?.type) return { errorMessage: null, errorType: null };
  const error = { message: raw.message ?? '', type: raw.type } as ChatMessageError;
  const shown = facts.share ? sanitizeVisitorError(error) : error;
  return {
    errorMessage: shown?.message ? shown.message.slice(0, 2000) : null,
    errorType: shown?.type?.toString() ?? null,
  };
};

const ATTRIBUTIONS = new Set<string>(['harness', 'provider', 'system', 'user']);

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** The CLI failure kind `normalizeHeterogeneousMessageError` recorded on the error, if any. */
const heteroKind = (error: Record<string, unknown> | null | undefined) => {
  const payload = error?.body as { details?: { kind?: unknown } } | undefined;
  return text(payload?.details?.kind);
};

/**
 * The classified failure, from the type the card shows (`errorType`: for a shared Agent already
 * the visitor-safe one, and then nothing of the owner's raw error, provider or model is read).
 * A CLI Agent's error carries its own classification (`errorRef`, `category`, ...) under the
 * umbrella `AgentRuntimeError` type, so that wins over the table's entry for the umbrella.
 */
const errorDetail = (
  facts: ChannelReplyErrorFacts,
  errorType: string | null,
): ChannelReplyErrorDetail | undefined => {
  if (!errorType) return undefined;
  // A share that replaced the owner's type with the public placeholder classifies nothing: the
  // placeholder's own entry would describe the placeholder, not what happened.
  if (facts.share && errorType !== facts.operation?.error?.type) return { code: errorType };
  const raw = facts.share ? undefined : facts.operation?.error;
  const kind = heteroKind(raw);
  const hetero = kind ? getHeteroErrorSpec(kind) : undefined;
  const spec = getErrorCodeSpec(errorType);
  const attribution = text(raw?.attribution) ?? hetero?.attribution ?? spec?.attribution;
  const retryable = raw?.retryable ?? hetero?.retryable ?? spec?.retryable;
  const detail: ChannelReplyErrorDetail = {
    attribution:
      attribution && ATTRIBUTIONS.has(attribution)
        ? (attribution as ChannelReplyErrorDetail['attribution'])
        : undefined,
    category: text(raw?.category) ?? hetero?.category ?? spec?.category,
    code: errorType,
    model: facts.share ? undefined : (facts.operation?.model ?? undefined),
    provider: facts.share ? undefined : (facts.operation?.provider ?? undefined),
    ref: text(raw?.errorRef) ?? formatErrorRef(errorType),
    retryable: typeof retryable === 'boolean' ? retryable : undefined,
  };
  for (const key of Object.keys(detail) as (keyof ChannelReplyErrorDetail)[])
    if (detail[key] === undefined) delete detail[key];
  return detail;
};

/**
 * The card written as soon as a reply fails: its kind and classified error, which a client renders
 * from, a fixed sentence per kind in the requester's language as the fallback, and the actions the
 * server allows. A model may refine the sentence later; this one
 * stands when it cannot.
 */
export const ruleBasedReplyError = (
  facts: ChannelReplyErrorFacts,
  locale: string,
  now = new Date(),
): ChannelReplyErrorDraft & { kind: ChannelReplyFailureKind } => {
  const kind = classifyReplyFailure(facts);
  const name = facts.agent.name || 'Agent';
  const chinese = isChineseLocale(locale);
  const copy = chinese ? ZH : EN;
  const visible = visibleError(facts);
  const error = errorDetail(facts, visible.errorType);
  const dispatch = dispatchContext(facts);

  let summary = copy[kind](name, !!facts.job.acceptedAt, !!facts.deviceId);
  if (dispatch?.stage === 'sandbox_spawn' && dispatch.missingCredential) {
    summary = chinese
      ? `${name} 未绑定可用设备，回退到云端沙箱时缺少凭证 ${dispatch.missingCredential}，回复没能启动。请绑定在线本地设备，或在凭证管理中添加 ${dispatch.missingCredential} 后重试。`
      : `${name} has no bound device and fell back to the cloud sandbox, which is missing ${dispatch.missingCredential}. Bind an online local device or add ${dispatch.missingCredential} in Credentials, then try again.`;
  } else if (isNoBoundDeviceFailure(facts)) {
    summary = chinese
      ? `${name} 还没有绑定可执行设备，回复没能启动。请连接并绑定本地设备后再试。`
      : `${name} has no bound device, so the reply could not start. Connect and bind a local device, then try again.`;
  }

  return {
    actions: replyFailureActions(kind, facts),
    deviceId: kind === 'device' || kind === 'silence' || kind === 'network' ? facts.deviceId : null,
    ...visible,
    ...(error && { error }),
    kind,
    occurredAt: now.toISOString(),
    summary,
  };
};
