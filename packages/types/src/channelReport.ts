/**
 * Outcome of posting a finished run's answer to a conversation. `not-delivered`: a run that is not
 * one this delivery carries.
 */
export type RunChannelPostResult =
  'not-delivered' | 'not-done' | 'posted' | 'silent' | 'unavailable';

/** Outcome of reporting a webhook-woken run; `gone` when the webhook or its delivery is gone. */
export type WebhookChannelReportResult = 'gone' | RunChannelPostResult;

/** Outcome of reporting an inbox-woken run to its owner. */
export type OwnerChannelReportResult =
  | 'no-account'
  | 'no-channel'
  | 'not-done'
  | 'posted'
  /** The agent chose silence (`NO_REPLY`), or ended without a text answer. */
  | 'silent';
