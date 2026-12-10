/** QStash callback that reports a webhook-woken run once it completes. */
export const INBOUND_WEBHOOK_REPORT_WEBHOOK = '/api/agent/webhooks/inbound-webhook-report';

/** A delivery target that cannot be used: unknown, unavailable, or not allowed for this Agent. */
export class ChannelDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChannelDeliveryError';
  }
}
