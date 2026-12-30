import { createSlackAdapter } from '@chat-adapter/slack';
import type { Chat as ChatBot, Message } from 'chat';
import debug from 'debug';

import type { AttachmentSource } from '@/server/services/aiAgent/ingestAttachment';
import {
  BOT_RUNTIME_STATUSES,
  getRuntimeStatusErrorMessage,
  updateBotRuntimeStatus,
} from '@/server/services/gateway/runtimeStatus';

import { warnAttachmentFailures } from '../attachmentDelivery';
import { MAX_IN_MEMORY_ATTACHMENT_BYTES } from '../loadAttachmentBuffer';
import {
  type BotPlatformRuntimeContext,
  type BotProviderConfig,
  ClientFactory,
  type ExtractFilesResult,
  messengerContentText,
  type PlatformClient,
  type PlatformMessenger,
  type ReplyTargets,
  type UsageStats,
  type ValidationResult,
} from '../types';
import { formatUsageStats } from '../utils';
import { SLACK_API_BASE, SlackApi, SlackFileTooLargeError } from './api';
import { SlackSocketModeConnection } from './gateway';
import { markdownToSlackMrkdwn } from './markdownToMrkdwn';
import { sendSlackAttachments } from './sendAttachments';

const log = debug('bot-platform:slack:bot');

const CONNECTED_STATUS_TTL_BUFFER_MS = 60 * 1000;
const DEFAULT_DURATION_MS = 8 * 60 * 60 * 1000; // 8 hours

export interface GatewayListenerOptions {
  durationMs?: number;
  waitUntil?: (task: Promise<any>) => void;
}

function extractChannelId(platformThreadId: string): string {
  return platformThreadId.split(':')[1];
}

function extractThreadTs(platformThreadId: string): string | undefined {
  return platformThreadId.split(':')[2];
}

/**
 * A top-level channel message arrives keyed by the thread under it (`slack:<channel>:<ts>`: the
 * adapter uses `thread_ts ?? ts`, and the message id is its own `ts`), so it is top-level exactly
 * when the two match. Its reply can stay in that thread or go to the channel (`slack:<channel>`,
 * posted without `thread_ts`). DMs and replies inside a thread answer where they are.
 */
function slackReplyTargets(
  platformThreadId: string,
  message: { id?: string },
): ReplyTargets | undefined {
  const channelId = extractChannelId(platformThreadId);
  const threadTs = extractThreadTs(platformThreadId);
  if (!channelId || !threadTs || channelId.startsWith('D')) return undefined;
  if (message.id !== threadTs) return undefined;

  return {
    channel: `slack:${channelId}`,
    // A Slack thread has no name, and it exists once the first reply lands in it.
    namesThread: false,
    openThread: async () => platformThreadId,
  };
}

/**
 * `slack:<channel>` is a reply posted at the top level of the channel. Subscribing it would route
 * every later message in the channel to the bot, so only a thread is subscribed.
 */
function isSlackSubscribable(platformThreadId: string): boolean {
  return platformThreadId.split(':').length !== 2;
}

// ---------- Shared runtime operations mixin ----------

function createMessenger(config: BotProviderConfig, platformThreadId: string): PlatformMessenger {
  const slack = new SlackApi(config.credentials.botToken);
  const channelId = extractChannelId(platformThreadId);
  const threadTs = extractThreadTs(platformThreadId);

  return {
    addReaction: (messageId, emoji) => slack.addReaction(channelId, messageId, emoji),
    createMessage: async (content) => {
      const text = messengerContentText(content);
      const attachments = typeof content === 'string' ? undefined : content.attachments;
      if (attachments?.length) {
        const sent = await sendSlackAttachments(slack, {
          attachments,
          channelId,
          initialComment: text,
          threadTs,
        });
        warnAttachmentFailures('bot-platform:slack:reply', sent.failures);
        if (sent.delivered > 0) return;
        // All attachments failed → fall through to text-only so the reply
        // still reaches the user.
      }
      if (!text.trim()) return;
      if (threadTs) {
        await slack.postMessageInThread(channelId, threadTs, text);
      } else {
        await slack.postMessage(channelId, text);
      }
    },
    // editMessage keeps the text-only contract. Slack v2 file attachments
    // can't be added to an existing message in-place — new chunks with
    // attachments flow through createMessage instead.
    editMessage: (messageId, content) =>
      slack.updateMessage(channelId, messageId, messengerContentText(content)),
    removeReaction: (messageId, emoji) => slack.removeReaction(channelId, messageId, emoji),
    replaceReaction: async (messageId, prevEmoji, nextEmoji) => {
      if (prevEmoji === nextEmoji) return;
      // Add first so the user always sees at least one bot reaction; if the
      // add fails, the previous emoji survives as a readable state.
      if (nextEmoji) await slack.addReaction(channelId, messageId, nextEmoji);
      if (prevEmoji) await slack.removeReaction(channelId, messageId, prevEmoji);
    },
  };
}

/**
 * Resolve attachments on an inbound Slack message into `AttachmentSource[]`.
 * Shared by both webhook and socket-mode clients.
 *
 * Slack is the easy case among the platforms that need re-fetching: the
 * adapter sets `att.url = file.url_private`, and `url` IS preserved by
 * `Message.toJSON`. So we don't need to dig into `message.raw` — we can
 * read the URL straight off each attachment after the round-trip.
 *
 * What we DO need is auth: `url_private` returns an HTML login page when
 * fetched without `Authorization: Bearer <bot_token>`. The adapter normally
 * encloses the bot token in a per-attachment `fetchData` closure, but the
 * closure dies on `Message.toJSON`. We use the bot token from `this.config`
 * via `SlackApi.downloadFile` instead.
 */
async function slackExtractFiles(
  api: SlackApi,
  message: Message,
): Promise<AttachmentSource[] | ExtractFilesResult | undefined> {
  const attachments = (message as any).attachments as
    | Array<{
        height?: number;
        mimeType?: string;
        name?: string;
        size?: number;
        type?: string;
        url?: string;
        width?: number;
      }>
    | undefined;
  if (!attachments?.length) return undefined;

  log('extractFiles: msgId=%s, attachments=%d', (message as any).id, attachments.length);

  const results: AttachmentSource[] = [];
  // Files refused by the in-memory cap: told to the agent, not silently dropped.
  const warnings: string[] = [];
  const tooLargeWarning = (name: string | undefined, bytes: number) =>
    `File "${name ?? 'attachment'}" (${(bytes / 1024 / 1024).toFixed(1)} MB) exceeds the ${
      MAX_IN_MEMORY_ATTACHMENT_BYTES / 1024 / 1024
    } MB attachment limit and could not be processed.`;

  for (const att of attachments) {
    if (!att.url) {
      log(
        'extractFiles: skipping attachment with no url_private (type=%s, name=%s)',
        att.type,
        att.name,
      );
      continue;
    }
    if (att.size && att.size > MAX_IN_MEMORY_ATTACHMENT_BYTES) {
      log('extractFiles: %s is %d bytes, over the cap; skipped', att.name, att.size);
      warnings.push(tooLargeWarning(att.name, att.size));
      continue;
    }
    try {
      const buffer = await api.downloadFile(att.url);
      results.push({
        buffer,
        mimeType: att.mimeType,
        name: att.name,
        size: att.size ?? buffer.length,
      });
      log(
        'extractFiles: downloaded %s (%d bytes) for type=%s',
        att.name ?? 'attachment',
        buffer.length,
        att.type,
      );
    } catch (error) {
      if (error instanceof SlackFileTooLargeError) {
        warnings.push(tooLargeWarning(att.name, error.bytes));
      }
      log('extractFiles: downloadFile failed for %s: %O', att.name ?? 'attachment', error);
    }
  }

  if (warnings.length > 0) {
    return { files: results.length > 0 ? results : undefined, warnings };
  }
  return results.length > 0 ? results : undefined;
}

// ---------- Webhook Client (existing behavior) ----------

class SlackWebhookClient implements PlatformClient {
  readonly id = 'slack';
  readonly applicationId: string;

  private config: BotProviderConfig;
  /** Lazy-cached SlackApi — keeps no state but avoids repeated allocs. */
  private _api?: SlackApi;

  constructor(config: BotProviderConfig, _context: BotPlatformRuntimeContext) {
    this.config = config;
    this.applicationId = config.applicationId;
  }

  private get api(): SlackApi {
    if (!this._api) {
      this._api = new SlackApi(this.config.credentials.botToken);
    }
    return this._api;
  }

  async start(): Promise<void> {
    log('Starting SlackBot (webhook) appId=%s', this.applicationId);
    await updateBotRuntimeStatus({
      applicationId: this.applicationId,
      platform: this.id,
      status: BOT_RUNTIME_STATUSES.starting,
    });

    try {
      await updateBotRuntimeStatus({
        applicationId: this.applicationId,
        platform: this.id,
        status: BOT_RUNTIME_STATUSES.connected,
      });
      log('SlackBot (webhook) appId=%s started', this.applicationId);
    } catch (error) {
      await updateBotRuntimeStatus({
        applicationId: this.applicationId,
        errorMessage: getRuntimeStatusErrorMessage(error),
        platform: this.id,
        status: BOT_RUNTIME_STATUSES.failed,
      });
      throw error;
    }
  }

  async stop(): Promise<void> {
    log('Stopping SlackBot (webhook) appId=%s', this.applicationId);
    await updateBotRuntimeStatus({
      applicationId: this.applicationId,
      platform: this.id,
      status: BOT_RUNTIME_STATUSES.disconnected,
    });
  }

  createAdapter(): Record<string, any> {
    return {
      slack: createSlackAdapter({
        botToken: this.config.credentials.botToken,
        signingSecret: this.config.credentials.signingSecret,
      }),
    };
  }

  getMessenger(platformThreadId: string): PlatformMessenger {
    return createMessenger(this.config, platformThreadId);
  }

  getReplyTargets(
    platformThreadId: string,
    message: { id?: string; raw?: unknown },
  ): ReplyTargets | undefined {
    return slackReplyTargets(platformThreadId, message);
  }

  shouldSubscribe(platformThreadId: string): boolean {
    return isSlackSubscribable(platformThreadId);
  }

  async extractFiles(
    message: Message,
  ): Promise<AttachmentSource[] | ExtractFilesResult | undefined> {
    return slackExtractFiles(this.api, message);
  }

  extractChatId(platformThreadId: string): string {
    return extractChannelId(platformThreadId);
  }

  /**
   * A reply thread is `slack:<channel>:<thread_ts>`, and `readMessages` only
   * knows channels (`conversations.history`) — reading the parent channel
   * would hand the model unrelated traffic while calling it "this
   * conversation". Only a plain channel / DM identifies itself exactly.
   */
  extractConversationId(platformThreadId: string): string | undefined {
    return extractThreadTs(platformThreadId) ? undefined : extractChannelId(platformThreadId);
  }

  formatMarkdown(markdown: string): string {
    return markdownToSlackMrkdwn(markdown);
  }

  formatReply(body: string, stats?: UsageStats): string {
    if (!stats || !this.config.settings?.showUsageStats) return body;
    return `${body}\n\n${formatUsageStats(stats)}`;
  }

  parseMessageId(compositeId: string): string {
    return compositeId;
  }
}

// ---------- Socket Mode Client (persistent) ----------

class SlackSocketModeClient implements PlatformClient {
  readonly id = 'slack';
  readonly applicationId: string;

  private abort = new AbortController();
  private bot: ChatBot<any> | null = null;
  private config: BotProviderConfig;
  private context: BotPlatformRuntimeContext;
  private gateway: SlackSocketModeConnection | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** Lazy-cached SlackApi — keeps no state but avoids repeated allocs. */
  private _api?: SlackApi;

  constructor(config: BotProviderConfig, context: BotPlatformRuntimeContext) {
    this.config = config;
    this.context = context;
    this.applicationId = config.applicationId;
  }

  private get api(): SlackApi {
    if (!this._api) {
      this._api = new SlackApi(this.config.credentials.botToken);
    }
    return this._api;
  }

  async start(options?: GatewayListenerOptions): Promise<void> {
    log('Starting SlackBot (socket mode) appId=%s', this.applicationId);

    this.stopped = false;
    this.abort = new AbortController();
    const durationMs = options?.durationMs ?? DEFAULT_DURATION_MS;
    const runtimeStatusTtlMs = durationMs + CONNECTED_STATUS_TTL_BUFFER_MS;
    await updateBotRuntimeStatus(
      {
        applicationId: this.applicationId,
        platform: this.id,
        status: BOT_RUNTIME_STATUSES.starting,
      },
      { redisClient: this.context.redisClient as any, ttlMs: runtimeStatusTtlMs },
    );

    try {
      if (this.bot) {
        await this.bot.shutdown().catch(() => {});
        this.bot = null;
      }

      const adapter = createSlackAdapter({
        botToken: this.config.credentials.botToken,
        signingSecret: this.config.credentials.signingSecret,
      });

      const { Chat, ConsoleLogger } = await import('chat');

      const chatConfig: any = {
        adapters: { slack: adapter },
        userName: `lobehub-gateway-${this.applicationId}`,
      };

      if (this.context.redisClient) {
        const { createIoRedisState } = await import('@chat-adapter/state-ioredis');
        chatConfig.state = createIoRedisState({
          client: this.context.redisClient as any,
          logger: new ConsoleLogger(),
        });
      }

      const bot = new Chat(chatConfig);
      this.bot = bot;
      await bot.initialize();

      const webhookUrl = `${(this.context.appUrl || '').trim()}/api/agent/webhooks/slack/${this.applicationId}`;

      this.gateway = new SlackSocketModeConnection({
        abortSignal: this.abort.signal,
        appToken: this.config.credentials.appToken,
        durationMs,
        signingSecret: this.config.credentials.signingSecret,
        webhookUrl,
      });

      const waitUntil = options?.waitUntil ?? ((task: Promise<any>) => task.catch(() => {}));
      const gatewayTask = this.gateway.connect();
      waitUntil(gatewayTask);
      await gatewayTask;

      if (!options) {
        this.refreshTimer = setTimeout(() => {
          if (this.abort.signal.aborted || this.stopped) return;

          log(
            'SlackBot appId=%s duration elapsed (%dh), refreshing...',
            this.applicationId,
            durationMs / 3_600_000,
          );
          this.abort.abort();
          this.start().catch((err) => {
            log('Failed to refresh SlackBot appId=%s: %O', this.applicationId, err);
          });
        }, durationMs);
      }

      await updateBotRuntimeStatus(
        {
          applicationId: this.applicationId,
          platform: this.id,
          status: BOT_RUNTIME_STATUSES.connected,
        },
        { redisClient: this.context.redisClient as any, ttlMs: runtimeStatusTtlMs },
      );

      log('SlackBot (socket mode) appId=%s started, webhookUrl=%s', this.applicationId, webhookUrl);
    } catch (error) {
      await updateBotRuntimeStatus(
        {
          applicationId: this.applicationId,
          errorMessage: getRuntimeStatusErrorMessage(error),
          platform: this.id,
          status: BOT_RUNTIME_STATUSES.failed,
        },
        { redisClient: this.context.redisClient as any, ttlMs: runtimeStatusTtlMs },
      );
      throw error;
    }
  }

  async stop(): Promise<void> {
    log('Stopping SlackBot (socket mode) appId=%s', this.applicationId);
    this.stopped = true;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.abort.abort();
    this.gateway?.close();
    this.gateway = null;
    if (this.bot) {
      await this.bot.shutdown().catch(() => {});
      this.bot = null;
    }
    await updateBotRuntimeStatus(
      {
        applicationId: this.applicationId,
        platform: this.id,
        status: BOT_RUNTIME_STATUSES.disconnected,
      },
      { redisClient: this.context.redisClient as any },
    );
  }

  createAdapter(): Record<string, any> {
    return {
      slack: createSlackAdapter({
        botToken: this.config.credentials.botToken,
        signingSecret: this.config.credentials.signingSecret,
      }),
    };
  }

  getMessenger(platformThreadId: string): PlatformMessenger {
    return createMessenger(this.config, platformThreadId);
  }

  getReplyTargets(
    platformThreadId: string,
    message: { id?: string; raw?: unknown },
  ): ReplyTargets | undefined {
    return slackReplyTargets(platformThreadId, message);
  }

  shouldSubscribe(platformThreadId: string): boolean {
    return isSlackSubscribable(platformThreadId);
  }

  async extractFiles(
    message: Message,
  ): Promise<AttachmentSource[] | ExtractFilesResult | undefined> {
    return slackExtractFiles(this.api, message);
  }

  extractChatId(platformThreadId: string): string {
    return extractChannelId(platformThreadId);
  }

  /**
   * A reply thread is `slack:<channel>:<thread_ts>`, and `readMessages` only
   * knows channels (`conversations.history`) — reading the parent channel
   * would hand the model unrelated traffic while calling it "this
   * conversation". Only a plain channel / DM identifies itself exactly.
   */
  extractConversationId(platformThreadId: string): string | undefined {
    return extractThreadTs(platformThreadId) ? undefined : extractChannelId(platformThreadId);
  }

  formatMarkdown(markdown: string): string {
    return markdownToSlackMrkdwn(markdown);
  }

  formatReply(body: string, stats?: UsageStats): string {
    if (!stats || !this.config.settings?.showUsageStats) return body;
    return `${body}\n\n${formatUsageStats(stats)}`;
  }

  parseMessageId(compositeId: string): string {
    return compositeId;
  }
}

// ---------- Factory ----------

export class SlackClientFactory extends ClientFactory {
  createClient(config: BotProviderConfig, context: BotPlatformRuntimeContext): PlatformClient {
    // Fall back to 'webhook' to preserve behavior for legacy provider rows
    // that pre-date the connectionMode field. New providers always go through
    // the form which seeds connectionMode from the schema default.
    const mode = (config.settings?.connectionMode as string) || 'webhook';
    if (mode === 'websocket' && config.credentials.appToken) {
      return new SlackSocketModeClient(config, context);
    }
    return new SlackWebhookClient(config, context);
  }

  async validateCredentials(
    credentials: Record<string, string>,
    settings?: Record<string, unknown>,
  ): Promise<ValidationResult> {
    if (!credentials.botToken) {
      return { errors: [{ field: 'botToken', message: 'Bot Token is required' }], valid: false };
    }
    if (!credentials.signingSecret) {
      return {
        errors: [{ field: 'signingSecret', message: 'Signing Secret is required' }],
        valid: false,
      };
    }
    if (settings?.connectionMode === 'websocket' && !credentials.appToken) {
      return {
        errors: [
          {
            field: 'appToken',
            message: 'App-Level Token is required for WebSocket (Socket Mode)',
          },
        ],
        valid: false,
      };
    }

    try {
      const res = await fetch(`${SLACK_API_BASE}/auth.test`, {
        headers: {
          'Authorization': `Bearer ${credentials.botToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = (await res.json()) as { ok: boolean; error?: string; bot_id?: string };
      if (!data.ok) throw new Error(data.error || 'auth.test failed');

      // Validate app token if provided
      if (credentials.appToken) {
        const appRes = await fetch(`${SLACK_API_BASE}/apps.connections.open`, {
          headers: {
            'Authorization': `Bearer ${credentials.appToken}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          method: 'POST',
        });
        if (!appRes.ok) throw new Error(`HTTP ${appRes.status}`);

        const appData = (await appRes.json()) as { ok: boolean; error?: string };
        if (!appData.ok) {
          return {
            errors: [
              { field: 'appToken', message: `App Token validation failed: ${appData.error}` },
            ],
            valid: false,
          };
        }
      }

      return { valid: true };
    } catch (error: any) {
      return {
        errors: [
          { field: 'botToken', message: error.message || 'Failed to authenticate with Slack API' },
        ],
        valid: false,
      };
    }
  }
}
