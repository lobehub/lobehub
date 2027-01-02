import { describe, expect, it } from 'vitest';

import { resolveSenderVisibility } from './senderVisibility';

const none = {
  hasAgentSender: false,
  hasBotSender: false,
  hasMcpSource: false,
  hasScmSource: false,
  hasSubAgentSender: false,
  hasWebhookSource: false,
  inWorkspace: false,
};

describe('resolveSenderVisibility', () => {
  it('hides the viewer’s own sender in personal mode', () => {
    expect(resolveSenderVisibility(none)).toEqual({ showAvatar: false, showTitle: false });
  });

  it('shows every sender in a workspace', () => {
    expect(resolveSenderVisibility({ ...none, inWorkspace: true })).toEqual({
      showAvatar: true,
      showTitle: true,
    });
  });

  it('shows a bot, agent or sub-agent sender in personal mode', () => {
    for (const key of ['hasBotSender', 'hasAgentSender', 'hasSubAgentSender'] as const) {
      expect(resolveSenderVisibility({ ...none, [key]: true })).toEqual({
        showAvatar: true,
        showTitle: true,
      });
    }
  });

  it('shows an event source mark but leaves the title to its header addon', () => {
    for (const key of ['hasScmSource', 'hasMcpSource', 'hasWebhookSource'] as const) {
      expect(resolveSenderVisibility({ ...none, [key]: true })).toEqual({
        showAvatar: true,
        showTitle: false,
      });
      expect(resolveSenderVisibility({ ...none, inWorkspace: true, [key]: true })).toEqual({
        showAvatar: true,
        showTitle: false,
      });
    }
  });
});
