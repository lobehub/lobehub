import { DEFAULT_INBOX_AVATAR } from '@lobechat/const';

import type { BuiltinAgentDefinition } from '../../types';
import { BUILTIN_AGENT_SLUGS } from '../../types';

/**
 * Owner of the personal onboarding topic. Onboarding never chats with it: the
 * row exists so the metadata topic has a virtual agent owner outside the inbox.
 * A topic with no agent or group would be listed as a legacy inbox topic.
 */
export const WEB_ONBOARDING: BuiltinAgentDefinition = {
  avatar: DEFAULT_INBOX_AVATAR,
  // No persisted model: nothing runs on this agent.
  runtime: { systemRole: '' },
  slug: BUILTIN_AGENT_SLUGS.webOnboarding,
};
