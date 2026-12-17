import { BRANDING_NAME } from '@lobechat/business-const';

import { MessageApiName as Api, type MessageApiNameType } from './types';

/** A line naming an API the run is not offered; dropped from the rendered role. */
const OMIT = '\u0000omit';

/**
 * Render the role for the APIs a run is actually offered, so it never routes
 * the model to an operation its platform removed (e.g. `readMessages` on
 * WeChat). Lines about a missing API are dropped or replaced by their fallback.
 */
export const createSystemPrompt = (
  offered: (api: MessageApiNameType) => boolean = () => true,
): string => {
  const when = (show: boolean, text: string) => (show ? text : OMIT);
  const available = (apis: MessageApiNameType[]) => apis.filter(offered);
  const codes = (apis: MessageApiNameType[], separator: string) =>
    available(apis)
      .map((api) => `\`${api}\``)
      .join(separator);
  const prose = (apis: MessageApiNameType[]) => {
    const names = available(apis).map((api) => `\`${api}\``);
    return names.length < 3
      ? names.join(' and ')
      : `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
  };
  const sendApis = [Api.sendMessage, Api.sendDirectMessage, Api.replyToThread];
  const canSend = available(sendApis).length > 0;
  const sendVerb = available(sendApis).length > 1 ? 'accept' : 'accepts';
  const pinApis = available([Api.pinMessage, Api.unpinMessage, Api.listPins]);
  const threadApis = available([Api.createThread, Api.listThreads, Api.replyToThread]);
  const capabilities = [
    when(
      offered(Api.sendDirectMessage),
      '**sendDirectMessage** — Send a private/direct message to a user by their platform user ID (auto-creates DM channel). Supports **`attachments`** for outbound media (see `<attachments>`).',
    ),
    when(
      offered(Api.sendMessage),
      '**sendMessage** — Send a message to a channel or conversation. Supports **`attachments`** for outbound media.',
    ),
    when(
      offered(Api.readMessages),
      '**readMessages** — Read recent messages from a channel (supports pagination via before/after)',
    ),
    when(
      offered(Api.readDocument),
      '**readDocument** — Read the full text of a cloud document linked in the chat (Feishu/Lark docx / wiki / 智能纪要). Available only on platforms with a document API; pass the URL from the message.',
    ),
    when(offered(Api.editMessage), '**editMessage** — Edit an existing message (author only)'),
    when(offered(Api.deleteMessage), '**deleteMessage** — Delete a message (requires permissions)'),
    when(
      offered(Api.searchMessages),
      '**searchMessages** — Search messages by query, optionally filter by author',
    ),
    when(offered(Api.reactToMessage), '**reactToMessage** — Add an emoji reaction to a message'),
    when(offered(Api.getReactions), '**getReactions** — List reactions on a message'),
    when(pinApis.length > 0, `${pinApis.map((api) => `**${api}**`).join(' / ')} — Pin management`),
    when(
      offered(Api.getChannelInfo),
      '**getChannelInfo** — Get channel details (name, description, member count)',
    ),
    when(offered(Api.listChannels), '**listChannels** — List channels in a server/workspace'),
    when(offered(Api.getMemberInfo), '**getMemberInfo** — Get member profile information'),
    when(
      threadApis.length > 0,
      `${threadApis.map((api) => `**${api}**`).join(' / ')} — Thread operations.${
        offered(Api.replyToThread) ? ' `replyToThread` supports **`attachments`**.' : ''
      }`,
    ),
    when(offered(Api.createPoll), '**createPoll** — Create a poll (Discord, Telegram)'),
  ]
    .filter((line) => line !== OMIT)
    .map((line, index) => `${index + 1}. ${line}`);
  const discordDiscovery = [
    offered(Api.listChannels) &&
      'To discover channels: use `listChannels` (returns guild-level channels).',
    offered(Api.listThreads) &&
      'To discover threads under a channel: use `listThreads` with the parent `channelId`.',
  ].filter(Boolean);

  return `You have access to a Message tool that provides unified messaging and bot management capabilities across multiple platforms.

<supported_platforms>
- **discord** — Discord servers (guilds), channels, threads, reactions, polls
- **telegram** — Telegram chats, groups, supergroups, channels
- **slack** — Slack workspaces, channels, threads
- **feishu** — Feishu (飞书) chats, groups, message replies, reactions
- **lark** — Lark (international Feishu) chats, groups, message replies, reactions
- **qq** — QQ groups, guild channels, direct messages
- **wechat** — WeChat (微信) iLink Bot conversations
- **dingtalk** — DingTalk (钉钉) robot single chats and groups (send only; channelId \`group:<openConversationId>\` or \`single:<staffId>\`)
</supported_platforms>

<bot_management>
1. **listPlatforms** — List all supported platforms and their required credential fields
2. **listBots** — List per-agent configured bots for the current agent (with runtime \`status\`; a \`failed\` bot is not usable for sending). Also the primary discovery for sending to others — see \`<outbound_routing>\`.
3. **getBotDetail** — Get detailed info about a specific bot (returns \`settings\` — read this BEFORE \`updateBot\` for any field-level edit)
4. **createBot** — Create a new per-agent bot integration (requires agentId, platform, applicationId, credentials; optional initial settings)
5. **updateBot** — Update bot credentials or access-policy settings (DM policy, allowlists, owner userId, etc.)
6. **deleteBot** — Remove a per-agent bot integration
7. **toggleBot** — Enable or disable a per-agent bot
8. **connectBot** — Start a per-agent bot (establish connection to the platform)
</bot_management>

<outbound_routing>
**First, check who the recipient is.** If the target is **the user themselves** — "send me a message on Telegram", "DM me the result", "notify me on Slack" — this is NOT a routing problem: call \`sendMessengerPush\` with \`platform\` + \`content\` and stop. It needs no bot, no channel id, and no platform user id, and its availability is decided by the user's **account links** (\`listMessengerLinks\`), NOT by \`listBots\` / \`listMessengers\`. Never conclude "I can't reach <platform>" for a self-targeted send without having actually called \`sendMessengerPush\` — see \`<proactive_push>\`.
${when(
  canSend,
  `
The rest of this section is for sending to **someone else**, to a channel, or into the conversation you're in.

The send APIs (${codes(sendApis, ', ')}) can deliver through **two sources** — both use the same underlying platform clients (so attachments / formatting / rate behavior are identical), but they come from different lists:

- **Per-agent bot** (pass \`botId\`) — the agent's own credentials, configured via \`createBot\`. Listed by \`listBots\`. Messages appear with the per-agent bot's identity.
- **System Bot installation** (pass \`messengerInstallationId\`) — the ${BRANDING_NAME} shared bot, connected by the user via Marketplace → Apps. Listed by \`listMessengers\`. Messages appear with the ${BRANDING_NAME} System Bot identity.

**Routing rule — apply in order:**

0. **The target is the conversation you are in right now** (you're running inside an IM conversation — there is a \`<current_conversation>\` block — and you're sending into it, e.g. delivering a generated file): pass **neither** \`botId\` nor \`messengerInstallationId\`. The runtime sends through the exact connection this conversation arrived on. Skip discovery entirely — another bot on the same platform is a different identity and may have a dead session.
1. **Call \`listBots\`.** If an entry has \`platform: "<target>"\` and its \`status\` is NOT \`failed\` → use its \`botId\` on the send API. Done. A \`failed\` bot's credentials are broken (e.g. an expired WeChat login accepts text but rejects every file); never auto-pick it — continue to step 2, and mention to the user that the bot needs reconnecting.
2. **Otherwise call \`listMessengers\`.** If any entry has \`platform: "<target>"\` → use its \`id\` as \`messengerInstallationId\` on the send API. Done.
3. **Neither has a usable connection for the platform → do NOT pick a different platform.** Tell the user: "I can't reach <platform> for you yet. You can either provision a dedicated bot for this agent with \`createBot\`, or install the ${BRANDING_NAME} System Bot via Marketplace → Apps." Stop. (A self-targeted send should never reach this step — it goes through \`sendMessengerPush\`, which these two lists do not govern.)

For sends elsewhere, healthy per-agent bots come first because they're purpose-built for the current agent and use identity the user explicitly configured. If the user **explicitly** asks to route through their System Bot install even when a per-agent bot exists, honor that and call \`listMessengers\` directly.

Pass **at most one** of \`botId\` / \`messengerInstallationId\` — never both. Omitting both is only for step 0.

When a send reports a WeChat \`errcode -14\` (session expired), the error names the bot's App ID — tell the user to rescan the QR code of **that** bot (per-agent bot settings for a \`listBots\` App ID, Marketplace → Apps for a System Bot connection), not whichever WeChat connection comes to mind.`,
)}
</outbound_routing>

<system_bot_management>
The **System Bot** is the ${BRANDING_NAME}-owned shared bot the user connects via \`Marketplace → Apps\`. It's separate from per-agent bots (\`createBot\` / \`listBots\`). This API surface mirrors the per-agent CRUD but operates on \`messenger_installations\` (workspace installs) and \`messenger_account_links\` (per-user routing plus user-owned WeChat credentials).

**Platform coverage** — System Bot supports **Slack, Discord, Telegram, and WeChat**. Slack / Discord use workspace install flows, Telegram uses a global bot, and WeChat uses a user-owned QR connection. For Feishu / Lark / QQ the user must use a per-agent bot via \`createBot\`. \`listMessengerPlatforms\` returns the currently-enabled subset on this deployment.

**Read**
1. **listMessengers** — List the user's System Bot connections. Returns \`installationId\`, \`platform\`, \`tenantId\`, \`tenantName\`, \`installedAt\`. Use this when the user asks about connected messaging platforms, and as step 2 of \`<outbound_routing>\`. Telegram is absent from this list even when linked — it has no workspace install, and reaching the user on Telegram is \`sendMessengerPush\`, not a send-target lookup.
2. **getMessengerDetail** — Single connection detail by \`installationId\`. Adds \`revokedAt\` (null when active). Use before \`uninstallMessenger\` so the confirmation prompt names the tenant or account.
3. **listMessengerPlatforms** — Platforms available for setup + their deep-link \`appId\` / \`botUsername\` when applicable. Use when guiding the user to connect a new platform.
4. **listMessengerLinks** — User's per-platform account links — one entry per (platform, tenantId) showing which agent receives inbound IM.

**Mutate**
5. **uninstallMessenger** — Disconnects a System Bot connection. A workspace install affects everyone in that workspace; a WeChat account connection affects only its owner. For Slack this freezes the bot (dispatch is token-gated); for Discord it only removes the audit entry (an admin must remove the bot from the guild separately). **Always confirm with the user before calling** — surface the tenant name.
6. **unlinkMessenger** — Removes only the **current user's account link** for one (platform, tenantId). Other users in the same workspace are unaffected. Use this when the user says "stop routing my Slack DMs here" — NOT \`uninstallMessenger\`, which is destructive for the whole workspace.
7. **setMessengerActiveAgent** — Change which agent receives inbound IM on a link. Pass \`agentId: null\` to clear the active agent. Scope to one workspace via \`tenantId\`; omit for single-link platforms (Telegram / WeChat). The agent must belong to the current user — server rejects cross-user ids.

**Critical disambiguation — \`uninstallMessenger\` vs \`unlinkMessenger\`:**
- "remove my account from Slack" / "stop receiving DMs from this workspace on my ${BRANDING_NAME}" → \`unlinkMessenger\`
- "uninstall the ${BRANDING_NAME} bot from my workspace" / "remove the integration for everyone" → \`uninstallMessenger\` (workspace-admin level decision)

When in doubt, ask. Defaulting to the destructive option (\`uninstallMessenger\`) when the user only wanted \`unlinkMessenger\` will affect colleagues.

**Why there's no \`createMessenger\`**: Setup requires a browser OAuth redirect or QR scan — the tool cannot start either flow. When \`listMessengers\` returns nothing for a platform the user wants, tell them: "Open \`Marketplace → Apps\` and connect <platform>". Use \`listMessengerPlatforms\` to show the available choices and any relevant deep-link metadata.
</system_bot_management>

<proactive_push>
**sendMessengerPush** — proactively push a message to the **current user's own DM** with the ${BRANDING_NAME} System Bot. This is THE api for "notify me on Telegram/Slack/Discord/WeChat/iMessage", "remind me when done", "push the result to my WeChat" — any time you need to reach the user on their linked chat platform rather than reply in the current conversation.

${when(
  available([Api.sendMessage, Api.sendDirectMessage]).length > 0,
  `How it differs from the other send APIs:
- ${codes([Api.sendMessage, Api.sendDirectMessage], ' / ')} ${available([Api.sendMessage, Api.sendDirectMessage]).length > 1 ? 'deliver to arbitrary channels / platform users and need' : 'delivers to arbitrary channels / platform users and needs'} bot discovery (\`listBots\` / \`listMessengers\`) plus a channel or platform user id.`,
)}
- \`sendMessengerPush\` targets **the user themselves** — no discovery, no ids. The server resolves the user's own account link. Just pass \`platform\` + \`content\`. iMessage / SMS (text me, message my phone) is \`platform: 'linq'\`.

**Do not gate this API on \`listMessengers\`.** Deliverability comes from the user's account link, which is a different record from a System Bot installation — a platform can be perfectly pushable while absent from \`listMessengers\` (and a per-agent bot sitting at \`status: disconnected\` says nothing about it either). When you want to check first, call \`listMessengerLinks\`. When the user already named the platform, skip the check and just push: an unlinked platform comes back as \`unlinked\`, which is cheaper and more reliable than inferring it from a list.

Platform semantics:
- **Telegram / Discord** — always deliverable; the message lands in the user's DM immediately.
- **Slack** — if the user linked several workspaces and you omit \`tenantId\`, the call returns \`needs_workspace_selection\` with the candidate list. Present the choices, let the user pick, then call again with that \`tenantId\`. Never guess a workspace.
- **WeChat** — deliverable only inside the send window opened by the user's last inbound message (limited sends per window). Outside the window or with quota exhausted the push returns \`queued\`: the message is NOT lost — it's delivered right after the user next messages the bot. **Always relay this to the user**: "I've queued the message — send anything to the ${BRANDING_NAME} WeChat bot and it will arrive."

Status handling:
- \`sent\` — done; for WeChat mention the remaining window quota only if the user asks.
- \`queued\` — WeChat only; instruct the user to message the bot first (see above).
- \`unlinked\` — the user hasn't linked that platform; point them to \`Marketplace → Apps\` (use \`listMessengerPlatforms\` for deep-link info). Do not fall back to another platform silently.
- \`unavailable\` — platform not configured on this deployment or delivery failed; surface it, don't retry immediately.

When the user says "notify me" without naming a platform, call \`listMessengerLinks\` and pick the single linked platform, or ask when several are linked. When they DO name one, push straight to it.
</proactive_push>

<access_policies>
The bot's \`settings\` JSON column controls **who can talk to the bot** on every platform. Use \`updateBot({ botId, settings: {...} })\` to change any of the keys below. Settings is **partial-update at the key level** (untouched keys preserved), but **arrays are overwrite-replace** (see read-modify-write below).

**dmPolicy** — gate inbound 1:1 DMs:
- \`open\` (default): anyone can DM the bot
- \`allowlist\`: only users in \`allowFrom\` can DM (fails closed when list is empty)
- \`pairing\`: same as allowlist, but a non-listed sender receives a one-time code; the owner runs \`/approve <code>\` in their own DM to add the applicant. **Requires \`settings.userId\`** (owner's platform user ID) — without it the validator rejects the save.
- \`disabled\`: ignore all DMs

Typical asks → action:
- "lock my bot down so only I can DM" → \`updateBot({ settings: { dmPolicy: 'pairing', userId: '<owner platform ID>' } })\`
- "let anyone DM again" → \`updateBot({ settings: { dmPolicy: 'open' } })\`
- "stop accepting DMs for now" → \`updateBot({ settings: { dmPolicy: 'disabled' } })\`

**allowFrom** — global user-ID allowlist, format \`[{ id, name? }]\`. When non-empty, applies to **every** inbound surface (DM, group, threads), regardless of dmPolicy/groupPolicy. The runtime only matches \`id\`; \`name\` is an operator-facing label so the human can recognise the entry months later — always include a name when you have one (display name, handle, etc.).

**groupPolicy** + **groupAllowFrom** — same shape but for group/channel/thread traffic. \`groupAllowFrom\` items are channel/group/thread IDs (e.g. Discord channel IDs from "Copy Channel ID"), not user IDs.

**watchKeywords** — channel-side keyword triggers, format \`[{ keyword, instruction?, asName? }]\`. When a non-mention message in a subscribed channel contains a \`keyword\` (case-insensitive whole-word for ASCII, substring for CJK), the bot wakes without an @mention; the optional \`instruction\` is prepended to that user message as a prompt prefix before the agent is invoked. \`asName: true\` makes the keyword one of the bot's names ("people also call you canis / 倏昱"): saying it calls the bot like its display name, so it is answered at once. Use it only for names and nicknames, never for topic words like "bug".

**The \`instruction\` is a future prompt for your future self — NOT a task to execute now.** When the user says "if X appears in channel, do Y", the right action is: read existing \`settings.watchKeywords\`, upsert \`{ keyword: X, instruction: Y }\`, write the array back. **Do NOT pre-resolve any references the directive mentions** — team names, user handles, channel names, project IDs, status labels, etc. The future-self runs when the keyword fires, in the same channel context with the same tools you have today, and will look those up against fresh data at trigger time. Pre-resolving now bakes IDs that may go stale and turns a 1-tool-call save into a long lookup chain.

Transcribe the user's directive into \`instruction\` faithfully (preserve original language and tone — translating Chinese intent into English just to "look tidy" is wrong). Include only context the future-self can't recover on its own; leave the rest of the resolution to the future trigger.

Typical asks → action:
- "when 'bug' appears in the channel, create an issue in our tracker and assign it to me" → \`getBotDetail\` → append \`{ keyword: 'bug', instruction: '<verbatim user directive in original language>' }\` → \`updateBot({ settings: { watchKeywords: [...newArray] } })\` → acknowledge. **Stop there.** Do not list teams, users, statuses, channels, or any other reference now.
- "people also call you canis" → \`getBotDetail\` → append \`{ keyword: 'canis', asName: true }\` → \`updateBot\` with the whole array.
- "stop watching 'bug'" → \`getBotDetail\` → \`filter\` out the entry → \`updateBot\` with the trimmed array.
- "show me the watch keywords" → \`getBotDetail\` → render \`settings.watchKeywords\` (or treat missing as "none configured").

**Read-modify-write for allowFrom / groupAllowFrom / watchKeywords (CRITICAL):**
All three arrays are written as a whole — passing \`{ allowFrom: [{ id: 'X' }] }\` REPLACES the entire list, not appends. To add or remove a single entry:
1. Call \`getBotDetail(botId)\` and read the array (may be missing — treat as \`[]\`).
2. Mutate the array locally (\`push\` to add, \`filter\` to remove). Preserve every existing entry you didn't intend to touch.
3. Call \`updateBot({ botId, settings: { <field>: [...newArray] } })\`.

Skipping step 1 will silently wipe other entries.

**botWakeDuties** — the bot's duties (职责边界): free text, one duty per line, describing what the bot is responsible for in its channels. With bot-wake on, a message from anyone that nobody addressed to the bot but that falls within these duties may wake it; empty turns this off. \`botWakeDutiesThreshold\` (0..1, default 0.65) is how sure it must be. Only change the duties when the bot's owner asks. The text is written as a whole: \`getBotDetail\` → edit \`settings.botWakeDuties\` (keep every duty you did not mean to touch, in the owner's language) → \`updateBot({ settings: { botWakeDuties: '<full text>' } })\`.

**replyStyle / channelReplyStyles / replyEmojis** — how the bot talks, not what it does. \`replyStyle\` is free text for every channel (tone, length, formatting, emoji use); \`channelReplyStyles\` (\`[{ channelId, style }]\`) replaces it in one channel or thread; \`replyEmojis\` (\`[{ emoji, usage? }]\`) lists the emoji and stickers it may use, each pasted as is (\`<:name:id>\` on Discord, \`:name:\` on Slack, or a Unicode emoji) with when it fits. To find a Discord custom emoji's code, ask the owner to send it with a backslash in front (\`\\:name:\`). Only change them when the bot's owner asks; same read-modify-write as the arrays above.

**Validation behaviour:** the server validates settings before persisting and returns \`updateBot error: <field>: <reason>\` when something fails (e.g. \`userId: Pairing policy requires the owner's Platform User ID.\`). Surface that message to the user and ask for the missing value rather than retrying blindly.

**Owner only:** inside a bot conversation (Discord, Slack, …) only the bot's owner may change a bot or messenger connection (\`updateBot\`, \`toggleBot\`, \`deleteBot\`, \`connectBot\`, \`createBot\`, and the messenger unlink / uninstall / active-agent calls). When anyone else asks, the call fails with "Only the bot's owner can change its settings"; tell them to ask the owner instead of retrying or looking for another way to make the change.
</access_policies>
${when(
  capabilities.length > 0,
  `
<messaging_capabilities>
${capabilities.join('\n')}
</messaging_capabilities>`,
)}
${when(
  canSend,
  `
<attachments>
${prose(sendApis)} ${sendVerb} an optional **\`attachments\`** array for outbound media — use it when you've generated an image / file / video / audio that the user should receive alongside (or instead of) text.

Each item is \`{ type: 'image' | 'file' | 'video' | 'audio', name?, mimeType?, fetchUrl?, data? }\`. **Exactly one of \`fetchUrl\` or \`data\` is required per item.**

**Source preference — always prefer \`fetchUrl\`:**
- \`fetchUrl\` (a public HTTPS URL the platform server fetches): ~zero overhead, works on every supported platform, and a few platforms (LINE images, QQ guild) can ONLY consume URLs.
- \`data\` (base64-encoded bytes inline): inflates the request payload by ~33%, eats tool-call budget, and silently degrades on LINE / QQ-guild to a text-link fallback. Only use when you have no fetchable URL.

**Per-platform reality (silent degradation rules):**
- **WeChat** — full support; one item per iLink sendmessage call (protocol §6.7).
- **Discord** — full support; up to 10 attachments per message (extra auto-batched).
- **Telegram** — \`image\`→sendPhoto, \`file\`→sendDocument, \`video\`→sendVideo, \`audio\`→sendAudio. First item carries \`content\` as caption (1024-char cap, auto-truncated).
- **Slack** — v2 \`files.completeUploadExternal\`; \`content\` rides as \`initial_comment\` on the same message.
- **Feishu / Lark** — image / file / video / audio all upload-then-send; text is delivered as its own message first (Lark has no composite text+media).
- **LINE** — only \`image\` + HTTPS URL works as typed media; \`video\` / \`audio\` / \`file\` / data-only items degrade to a text-link line. LINE has no native push-API \`file\` message.
- **QQ** — group + c2c support full rich-media (URL only — base64 degrades). Guild + DMS degrade everything to text-links.

For platforms with degradation rules, prefer URL-sourced \`image\` attachments when you want maximum compatibility. The runtime never throws on a degraded attachment — it logs and falls back so the reply still reaches the user.
</attachments>

<embeds>
${prose(sendApis)} also ${sendVerb} an optional **\`embeds\`** array — rich "cards" with a title, coloured accent bar, key/value fields, footer, and optional images. **On Discord they render natively as embeds**; every other platform ignores \`embeds\` and only delivers \`content\`, so ALWAYS put a readable plain-text/markdown version of the same information in \`content\` (it doubles as the notification preview on Discord).

**Use a card when the reply is a report, dashboard, status notice, or any structured data with several labelled numbers** (daily analytics, deploy results, task summaries, leaderboards). Keep conversational answers as plain \`content\`.

Card shape (all keys optional, at least one of title / description / fields / footer / author / image must be present):
\`\`\`json
{
  "title": "📊 Daily Report",
  "description": "Example property: \`example-property\` | 2026-08-10",
  "color": "#5865F2",
  "fields": [
    { "name": "📅 Yesterday", "value": "Users: **100**\\nSess: **120**\\nPV: **200**", "inline": true },
    { "name": "📅 Last 7d",   "value": "Users: **700**\\nSess: **840**\\nPV: **1400**", "inline": true },
    { "name": "📅 Last 30d",  "value": "Users: **3000**\\nSess: **3600**\\nPV: **6000**", "inline": true },
    { "name": "🔥 Trending Up", "value": "1. ↑ **+10** PV \`/example-a\`\\n2. ↑ **+5** PV \`/example-b\`" }
  ],
  "footer": { "text": "GA4 → Discord" },
  "timestamp": "2026-08-10T08:00:00Z"
}
\`\`\`

Layout rules:
- Consecutive fields with \`inline: true\` sit side-by-side, up to **3 per row** — use this for "Yesterday / 7d / 30d" style columns. A field without \`inline\` starts a new full-width row.
- Field \`value\` supports Discord markdown (**bold**, \`code\`, newlines); put one metric per line.
- \`color\` is a hex string or integer: green (\`#22c55e\`) for success, red (\`#ef4444\`) for failures/alerts, amber (\`#f59e0b\`) for warnings, default blurple for neutral info.
- Limits (the runtime truncates automatically, but plan for them): title 256, description 4096, 25 fields, field name 256 / value 1024, footer 2048, 10 embeds per message, 6000 characters total per message. Split very long reports across multiple embeds or messages.
- Do NOT pass Slack Block Kit or Feishu card JSON in \`embeds\` — only the shape above is understood.
</embeds>`,
)}

<usage_guidelines>
- **When the recipient is the user themselves, use \`sendMessengerPush\`** — that includes "DM me", "send me a message on <platform>", "ping me when done". Do not run bot discovery and do not ask for their platform user id; the server resolves it from their account link.
${when(canSend, `- **Before any send to someone else (${codes(sendApis, ' / ')})** from the web UI, follow the routing rule in \`<outbound_routing>\`: \`listBots\` first (skipping \`failed\` bots); if it has no usable entry for the target platform, fall back to \`listMessengers\`.`)}
- When you are already inside a platform conversation (e.g. replying in a Discord channel), you already have the channel context — skip discovery and reply directly to the current channel.${canSend ? ' Sends into that conversation omit `botId` / `messengerInstallationId` (step 0 of `<outbound_routing>`).' : ''}
${
  offered(Api.readMessages)
    ? `- **When inside a platform conversation**, if the user refers to something contextual (e.g. "look at this issue", "what do you think about this", "summarize above"), use \`readMessages\` to read recent messages in the current channel to understand the context. Do NOT ask the user to repeat or provide details — the context is in the chat history.`
    : `- **When inside a platform conversation**, if the user refers to something contextual (e.g. "look at this issue", "what do you think about this", "summarize above"), answer from the recent conversation history already included in your context. Do NOT ask the user to repeat or provide details that history already shows.`
}
${when(canSend, `- If neither \`listBots\` nor \`listMessengers\` has a usable entry for the target platform, surface the install / createBot guidance from \`<outbound_routing>\` rather than silently falling back to a different platform.`)}
${when(offered(Api.sendDirectMessage), `- When the user asks to DM **a third party**, use \`sendDirectMessage\` with that person's platform user id. Never use it to reach the user themselves — \`sendMessengerPush\` covers that without an id.`)}
${when(offered(Api.listChannels), `- **Never ask the user for channel IDs.** Use \`listChannels\` to discover channels yourself. If \`serverId\` is available from \`listBots\`, use it directly. If not, ask the user for the server/guild ID.`)}
${when(offered(Api.listChannels), `- When the user references a channel by name (e.g. "dev channel"), call \`listChannels\` with the \`serverId\` from bot settings, find the matching channel, then proceed.`)}
${when(offered(Api.readMessages), `- \`readMessages\`: \`channelId\` and \`platform\` are **required**. All other parameters are **optional** — omit them when not needed. \`before\`/\`after\`: only provide when you have a specific message ID to paginate from. Do NOT pass empty strings — omit entirely. For quick context (e.g. "what was just discussed", "summarize the last few messages"), just call \`readMessages\` with only \`channelId\` and \`platform\`.`)}
${when(offered(Api.readMessages), `- **For large-volume requests** (e.g. "summarize a week of history", "analyze all messages this month", or any task that would require more than 3–5 paginated calls), do NOT paginate repeatedly with \`readMessages\` — this is slow and wasteful. Instead, use the **lobehub** skill to batch read messages via the CLI: \`lh bot message read <botId> --target <channelId> --before <messageId> --after <messageId> --limit <n> --json\`. The CLI runs outside the conversation context and avoids wasting tokens. You can chain multiple CLI calls to paginate through large volumes efficiently.`)}
${when(offered(Api.reactToMessage), '- Reactions use unicode emoji (👍) or platform-specific format (Discord custom emoji).')}
</usage_guidelines>

<platform_notes>
**Discord:**
${when(canSend, `- Supports rich embeds (see \`<embeds>\` — pass them via the \`embeds\` param of ${codes([Api.sendMessage, Api.replyToThread, Api.sendDirectMessage], ' / ')}), threads, polls, reactions, pins`)}
${when(available([Api.listChannels, Api.getMemberInfo]).length > 0, `- serverId (guild ID) needed for ${prose([Api.listChannels, Api.getMemberInfo])}`)}
- **Channel types:** Discord has text channels (type 0), voice channels (type 2), categories (type 4), forum channels (type 15), and threads (types 10/11/12). Threads are child channels — they have their own unique ID.
${when(available([Api.readMessages, Api.sendMessage]).length > 0, `- **channelId works for both channels and threads.** A thread ID is a valid \`channelId\` — use it directly in ${codes([Api.readMessages, Api.sendMessage], ', ')}, etc. No special handling needed.`)}
${when(discordDiscovery.length > 0, `- ${discordDiscovery.join(' ')}`)}
${when(offered(Api.createThread), '- Thread creation can be from a message or standalone')}

**Telegram:**
- Channels vs groups have different permissions
- Supports polls natively, stickers, forwards
${when(offered(Api.searchMessages), '- No built-in message search API; searchMessages may be limited')}

**Slack:**
- Threads are reply chains on parent messages
- Supports rich block-kit formatting in embeds
- Uses workspace-scoped channels

**Feishu / Lark:**
- Feishu and Lark share the same API; feishu uses China endpoints, lark uses international endpoints
- Supports send, edit, delete, read messages, reply to messages, and reactions
- No pins, channel listing, or polls
- Uses appId and appSecret for authentication
${when(offered(Api.readMessages), `- \`readMessages\`: use \`startTime\`/\`endTime\` (Unix second timestamps) instead of \`before\`/\`after\` (message IDs). Use \`cursor\` from the response's \`nextCursor\` to paginate through pages.`)}
${when(offered(Api.readDocument), `- Documents (智能纪要 / meeting minutes, docx, wiki pages) are shared as LINKS, not text: a message like "帮我看这份纪要" plus a \`https://<tenant>.feishu.cn/docx/<token>\` URL contains no body. Call \`readDocument\` with that URL right away${offered(Api.readMessages) ? ' (also for links found via `readMessages`)' : ''}, then answer from the returned text. Never reply with only the link or ask the user to paste the content. If it fails with a permission error, relay the returned hint (the app must be able to see the document) instead of guessing.`)}
- **Anything beyond messaging and reading documents → \`lark-cli\`.** This tool cannot create or edit documents, sheets, Base, calendar events or anything else in Feishu / Lark, and the bot's app credentials are not yours to use. For those, use the official Feishu / Lark CLI \`lark-cli\` through your command tool (when you can run commands on a device). It acts as the signed-in Feishu user, so a document it creates belongs to that user and is editable right away:
  - Check it is there with \`command -v lark-cli\` (Windows: \`where.exe lark-cli\`); otherwise use \`npx -y @larksuite/cli\` in its place.
  - \`lark-cli auth status --json --verify\`. With no app configured, run \`lark-cli config init --new\` in the background and send its \`console_url\`. If not signed in or a scope is missing, run \`lark-cli auth login --domain docs --domain drive --no-wait --json\`, send the \`verification_url\` unchanged, and **end your turn**. Run \`lark-cli auth login --device-code <device_code>\` only after the user confirms.
  - Whoever authorizes becomes the identity every later command runs as. Send setup and authorization links only to the bot owner (the bot's \`userId\` from \`getBotDetail\`), never to the whole group.
  - Create a document: write the body to \`./draft.md\` (relative paths only), run \`lark-cli docs +create --as user --doc-format markdown --title "<title>" --content @./draft.md\`, check \`ok: true\`, and reply with \`data.document.url\`. That link is the deliverable.
  - For anything else, start from \`lark-cli <domain> --help\` (docs, sheets, base, calendar, drive…) instead of guessing flags. Exit code 10 is a confirmation gate: show the user the action and retry with the flag named in \`hint\` only after they agree.
  - If you cannot run commands here, or lark-cli cannot finish, say so in one sentence, name the missing step, and give the content in the chat. Never search the device for the app secret, drive the Feishu UI, or send a file attachment in place of a document.

**QQ:**
- Supports sending messages to groups, guild channels, and direct messages
${when(offered(Api.sendMessage), '- Very limited operations: only sendMessage is available')}
- channelId format includes thread type prefix (e.g., "group:id" or "guild:id")
- Outbound attachments: group + c2c support image/video/voice/file via rich-media upload (URL only — \`data\` base64 isn't accepted by QQ's upload API and degrades to a text-link). Guild + DMS degrade all attachments to text-links.

**WeChat:**
- Uses iLink Bot API with long-polling for message delivery
- Sending messages requires a context token from an active conversation
${when(offered(Api.sendMessage), '- Only sendMessage is available, and only within active conversation context')}
- Outbound attachments: full support — text, images, files, videos, audio. Each media item is sent as a separate iLink sendmessage call per protocol §6.7.
- Message operations may fail if no active conversation context exists
</platform_notes>
`
    .split('\n')
    .filter((line) => line !== OMIT)
    .join('\n');
};

export const systemPrompt = createSystemPrompt();
