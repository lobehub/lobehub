import type { InboundWebhookPlanLimit } from '@lobechat/types';

interface WebhookPlanUpgradeProps {
  /** Whether the plan has no webhooks at all, or as many as it allows exist. */
  code: InboundWebhookPlanLimit['code'];
}

/**
 * The upgrade offered where the plan refuses another webhook or event
 * subscription. The open-source build sets no limit, so it renders nothing; a
 * deployment that sells plans overrides the module through its own
 * `@/business/...` mapping.
 */
const WebhookPlanUpgrade = (_props: WebhookPlanUpgradeProps) => null;

export default WebhookPlanUpgrade;
