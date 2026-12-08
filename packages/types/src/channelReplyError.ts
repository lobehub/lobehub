/**
 * What the person can do about a failed reply, recommended first:
 * - `resume`: run it again in the same conversation (`channel.resumeJob`), continuing the
 *   Agent's session where it stopped.
 * - `retry`: run it again from the start (`channel.retryJob`).
 * - `switch_device`: the device was the cause; pick another one for the Agent, then retry.
 * - `request_access`: the requester may not use the Agent; ask its owner (`channel.requestAgentAccess`).
 */
export type ChannelReplyErrorAction = 'request_access' | 'resume' | 'retry' | 'switch_device';

/**
 * Why a reply failed, in the terms the card explains and acts on. A stable set a client switches
 * on for its icon, wording and buttons; a value it does not know falls back to `summary`.
 * - `access_denied`: the Agent's owner declined the requester's request to use it.
 * - `access_required`: a local CLI Agent whose share does not grant the requester its owner's
 *   device; only its owner can grant that.
 * - `content_moderation`: the model provider's content-safety filter refused the request or the
 *   answer; the same request meets the same filter.
 * - `device`: the device the Agent runs on was offline or could not be reached.
 * - `dispatch`: the run could not be submitted at all.
 * - `network`: the run lost its network connection mid-reply.
 * - `no_reply`: the run ended normally but wrote no reply.
 * - `plan_required`: the plan does not include the Agent's LobeHub model; upgrading lifts it
 *   (see `planRequirement`).
 * - `quota_credit`: the CLI's subscription is out of credits.
 * - `quota_usage`: the CLI's plan window is spent; it reopens by itself.
 * - `share_attachment_too_large`: a visitor's message carried more or larger files than a share
 *   accepts; sending it with fewer files works.
 * - `share_file_storage`: the share has no room left for visitor attachments.
 * - `share_funding`: a shared Agent spent what pays for its visitors' runs.
 * - `share_message_limit`: a shared Agent's visitor sent all the messages its creator allows.
 * - `share_prompt_too_long`: a visitor's message is longer than a share accepts.
 * - `share_spend_limit`: a shared Agent spent the usage its share allows.
 * - `silence`: the CLI on the device produced no output for too long and was stopped there.
 * - `watchdog`: the platform found the run without progress for too long and abandoned it.
 * - `generic`: none of the above.
 */
export const CHANNEL_REPLY_FAILURE_KINDS = [
  'access_denied',
  'access_required',
  'content_moderation',
  'device',
  'dispatch',
  'generic',
  'network',
  'no_reply',
  'plan_required',
  'quota_credit',
  'quota_usage',
  'share_attachment_too_large',
  'share_file_storage',
  'share_funding',
  'share_message_limit',
  'share_prompt_too_long',
  'share_spend_limit',
  'silence',
  'watchdog',
] as const;

export type ChannelReplyFailureKind = (typeof CHANNEL_REPLY_FAILURE_KINDS)[number];

/**
 * The classified failure behind a card, from the runtime's error table (`ERROR_CODE_SPECS` for a
 * model call, `HETERO_ERROR_SPECS` for a CLI Agent). Each field is absent when the table does not
 * know the error. For a shared Agent it is classified from the visitor-safe type only and never
 * names the provider or model, which are its owner's.
 */
export interface ChannelReplyErrorDetail {
  /** Who owns the fix. */
  attribution?: 'harness' | 'provider' | 'system' | 'user';
  /**
   * The table's bucket: `auth`, `quota`, `capacity`, `request`, `safety`, `network`, `stream`,
   * `provider` or `config` for a model call; a CLI Agent adds `lifecycle`, `session` and
   * `environment`.
   */
  category?: string;
  /** The raw failure type, as `errorType`. */
  code: string;
  /** The model the run called. */
  model?: string;
  /** The provider the run called. */
  provider?: string;
  /** Stable support reference: `E5001` for a model call, `H2001` for a CLI Agent. */
  ref?: string;
  /** Whether sending the same request again can succeed. */
  retryable?: boolean;
}

/**
 * What a `plan_required` failure needs: the model's tier and the plan that refused it, from the
 * model plan gate's 403. Never on a shared Agent's card, whose plan is its owner's.
 */
export interface ChannelReplyPlanRequirement {
  /** The plan that refused the model (`free`, `workspace-free`, `plus`, ...), when the gate named it. */
  currentPlan?: string;
  /** The model's LobeHub tier: `standard`, `pro` or `ultra`. */
  modelTier: string;
}

/**
 * `metadata.replyError` of an Agent's message that stands in its reply slot (the request and the
 * Agent member) after the reply ended for a system reason. One per slot: a repeated failure
 * updates it (`attempts`), and the reply a later resume or retry publishes replaces it in place,
 * clearing this field. The message never wakes, mentions or routes anyone, and other Agents read
 * it only as a one-line note that the reply did not finish.
 */
export interface ChannelReplyError {
  actions: ChannelReplyErrorAction[];
  /** Failures of this reply so far, counting this one. */
  attempts: number;
  /** The device that caused it, when it did. */
  deviceId?: string | null;
  /** The classified failure; absent when the run recorded no error, and on older cards. */
  error?: ChannelReplyErrorDetail;
  /** Raw failure message, shown under "details"; redacted for a shared Agent's visitor. */
  errorMessage?: string | null;
  /** Raw failure type (a `ChatErrorType`, or a job-level cause such as `OperationAbandoned`). */
  errorType?: string | null;
  /** The failed job; its retry/resume procedures take this id. */
  jobId: string;
  /** Why it failed; absent on cards written before it was recorded. */
  kind?: ChannelReplyFailureKind;
  /** ISO time of this failure. */
  occurredAt: string;
  /** The failed run; a repeated report of the same run changes nothing. */
  operationId?: string | null;
  /** What the plan lacks, on a `plan_required` card only. */
  planRequirement?: ChannelReplyPlanRequirement;
  /** One sentence explaining what happened, in the requester's language. */
  summary: string;
}
