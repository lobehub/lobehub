export interface ChatTopicBotContext {
  applicationId: string;
  /**
   * Whether the sender, not being the owner, sits in a channel whose members
   * may all use the owner's devices (`settings.devicePolicy = 'channel'` +
   * `settings.deviceChannelAllowFrom`). Absent means no channel grant.
   */
  isDeviceChannelGranted?: boolean;
  /**
   * Whether the conversation is outside the channels the owner limited device
   * use to (`settings.deviceChannelPolicy = 'allowlist'` +
   * `settings.deviceChannelAllowFrom`). Denies device access to everyone,
   * the owner included. Absent means no channel restriction.
   */
  isDeviceChannelRestricted?: boolean;
  /**
   * Whether the sender, not being the owner, is on the owner's device list
   * (`settings.devicePolicy = 'allowlist'` + `settings.deviceAllowFrom`).
   * Computed with `isOwner` in `buildBotContext`; absent means not trusted.
   */
  isDeviceTrusted?: boolean;
  /**
   * Whether the conversation is one-to-one with the bot. Absent means a group, or a run started
   * before this was recorded; either way other people may see the answer.
   */
  isDirectMessage?: boolean;
  /**
   * Whether the message sender is the bot owner. Computed at the bot
   * router/dispatcher entry point as
   *   `senderExternalUserId === settings.userId`.
   *
   * Downstream policy (`resolveDeviceAccessPolicy`) consumes this directly
   * and never recomputes — the routers own the owner-identity check.
   *
   * Fail-closed: if `settings.userId` is missing or the sender ID can't be
   * resolved, this MUST be `false`. Never default to `true` "when in doubt".
   */
  isOwner: boolean;
  /**
   * Set when the run originated from the shared Messenger bot (Telegram global
   * token, Slack per-workspace install, Discord global token). The value is
   * the messenger installation key (`<platform>:<tenantId>` or
   * `<platform>:singleton`) — `BotCallbackService` uses its presence as the
   * deterministic switch to resolve credentials via the messenger install
   * store instead of `agent_bot_providers`.
   */
  messengerInstallationKey?: string;
  platform: string;
  platformThreadId: string;
  /**
   * Platform-assigned ID of the actual sender of the inbound message
   * (e.g. Discord/Slack `user.id`, Telegram `from.id`). Distinct from
   * `applicationId` (the bot itself) — required so downstream code can tell
   * "owner @ bot" apart from "external user @ bot" without re-reading
   * platform-specific message shapes.
   */
  senderExternalUserId: string;
}
