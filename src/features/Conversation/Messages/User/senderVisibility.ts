interface SenderVisibilityInput {
  /** The row was sent by a sibling agent (`lh agent run`). */
  hasAgentSender: boolean;
  /** The row came in through a bot channel. */
  hasBotSender: boolean;
  /** A connector event (MCP subscription) woke the agent. */
  hasMcpSource: boolean;
  /** A pull request event woke the agent. */
  hasScmSource: boolean;
  /** A background sub-agent reports back. */
  hasSubAgentSender: boolean;
  /** A webhook call woke the agent. */
  hasWebhookSource: boolean;
  /** The conversation belongs to a workspace. */
  inWorkspace: boolean;
}

/**
 * Who a user row is shown as coming from. In a workspace every row shows its
 * sender so ownership stays visible; in personal mode only rows someone or
 * something else wrote do. An event source (SCM, MCP, webhook) brings its own
 * title in the header addon, so the generic name is hidden for it.
 */
export const resolveSenderVisibility = ({
  hasAgentSender,
  hasBotSender,
  hasMcpSource,
  hasScmSource,
  hasSubAgentSender,
  hasWebhookSource,
  inWorkspace,
}: SenderVisibilityInput) => {
  const eventSource = hasScmSource || hasMcpSource || hasWebhookSource;
  const showAvatar =
    inWorkspace || hasBotSender || hasAgentSender || hasSubAgentSender || eventSource;

  return { showAvatar, showTitle: showAvatar && !eventSource };
};
