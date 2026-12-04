/** QStash callback that reports a webhook-woken run once it completes. */
export const INBOUND_WEBHOOK_REPORT_WEBHOOK = '/api/agent/webhooks/inbound-webhook-report';

/**
 * Nobody can approve a tool call in a run whose answer is delivered elsewhere: the run's Topic is
 * not where the people are. Such a run never waits; tools marked `always` are skipped.
 */
export const CHANNEL_DELIVERY_INTERVENTION = { approvalMode: 'headless' } as const;

/** A delivery target that cannot be used: unknown, unavailable, or not allowed for this Agent. */
export class ChannelDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChannelDeliveryError';
  }
}
