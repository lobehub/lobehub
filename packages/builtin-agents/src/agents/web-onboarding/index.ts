import { DEFAULT_ONBOARDING_MODEL, DEFAULT_ONBOARDING_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_INBOX_AVATAR } from '@lobechat/const';

import type { BuiltinAgentDefinition } from '../../types';
import { BUILTIN_AGENT_SLUGS } from '../../types';

/**
 * Owner of the personal onboarding topic. Onboarding never chats with it: the
 * row exists so the metadata topic has a virtual agent owner outside the inbox.
 */
export const WEB_ONBOARDING: BuiltinAgentDefinition = {
  avatar: DEFAULT_INBOX_AVATAR,
  persist: {
    model: DEFAULT_ONBOARDING_MODEL,
    provider: DEFAULT_ONBOARDING_PROVIDER,
  },
  runtime: { systemRole: '' },
  slug: BUILTIN_AGENT_SLUGS.webOnboarding,
};
