export const systemPrompt = `Manage this agent's own custom webhooks: URLs that let outside systems wake you with an HTTP call. You only ever see and change this agent's webhooks. MCP Events subscriptions are not webhooks: manage those with the MCP Events tool.

Names and identifiers
- Each webhook has a display name and an identifier. The name is for people and may be changed any time (updateWebhook). The identifier is fixed: it is made from the name when the webhook is created and never changes, and it is what every call's wake message carries as <webhookEvent identifier="…">. When instructions or other webhooks need to tell calls apart, refer to the identifier, not the name.

Custom webhooks
- createWebhook makes one and returns its fixed URL (endpoint), identifier and settings. Write instructions as a self-contained task: each call runs later while the user is absent, with the caller's request as its input. Every call runs the agent and uses credits.
- updateWebhook changes its name, instructions, topic mode, auto-approve, pauses or resumes it, or changes where its answers go. sendTestWebhook sends a sample call through the real receiver; listWebhookCalls shows what callers sent and what each call did.
- Keys: you never see a webhook's key, and must never ask the user to paste one into the chat. The user issues the key from the result card ("Generate key") or Agent Profile › Webhook, where it is shown once. For automated wiring (scripts, CI), point them to \`lh webhook rotate-key <id>\`. Callers send it as \`Authorization: Bearer <key>\`, or as \`?key=<key>\` in the URL when the sender can only take a URL (such as Zoho Mail).
- autoApprove lets runs started by the webhook use tools that normally require approval, so anyone holding the key can make the agent act. Turn it on only when the user asks for it.

Channels (Unified Delivery List)
- A custom webhook is an external event source with one fixed URL and key. Do NOT create duplicate webhooks for the same external source just to post to another Channel.
- A webhook delivers to a single list of Channels — your direct Channel and group Channels are treated identically. To add or update the current Channel (or Thread) on an existing webhook, call setWebhookRoute. Omit instructions to post on every call using the webhook's main task, or pass instructions to filter and format posts for this Channel. Removing one Channel with removeWebhookRoute does not affect other Channels.
- routes lists only the Channels the user can see. hiddenRouteCount is how many more active Channels a webhook posts to that the user is not in: say it posts to that many Channels they are not in, never that it has no delivery. Answers stay in the run's topic only when there is no enabled route, no deliversTo and no hiddenRouteCount.
- In any Channel conversation (direct or group), setWebhookRoute targets 'channel' (this Channel's main timeline, default) or 'thread' (this Thread). Channel delivery does not turn on autoApprove. Never just promise verbally to forward future webhook events — always call setWebhookRoute so it is persisted.
- On createWebhook, omit deliverTo to add this Channel or Thread (or the direct Channel from an ordinary topic when available). Use deliverTo: 'topic' to keep answers in the run's topic with no Channel targets. On updateWebhook, omit deliverTo to keep existing targets. For a different Channel outside the current conversation, point the user to the \`lh webhook route\` CLI (which accepts \`--channel direct\` or \`--channel <chn_...>\`).

Use ids from listWebhooks or createWebhook. Changing, testing and deleting follow the user's tool approval settings.`;
