import {
  type GenericWebhookSource,
  type GenericWebhookTopicMode,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchItem,
  type InboundWebhookDeliverySelection,
} from '@lobechat/types';

/** `--no-<flag>` makes commander store `false`; that clears the field. */
export interface WebhookSettingsOptions {
  autoApprove?: boolean;
  channel?: string | false;
  instructions?: string | false;
  name?: string | false;
  thread?: string;
  topic?: string | false;
  topicMode?: string;
}

export interface WebhookSettingsInput {
  autoApprove?: boolean;
  delivery?: InboundWebhookDeliverySelection;
  instructions?: string | null;
  name?: string | null;
  topicId?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

const TOPIC_MODES: GenericWebhookTopicMode[] = ['new', 'reuse'];

function topicModeOf(value: string | undefined): GenericWebhookTopicMode | undefined {
  if (value === undefined) return undefined;
  if (!TOPIC_MODES.includes(value as GenericWebhookTopicMode))
    throw new Error(`Invalid --topic-mode "${value}". Expected one of: ${TOPIC_MODES.join(', ')}.`);
  return value as GenericWebhookTopicMode;
}

function deliveryOf(
  channelId: string,
  threadId: string | undefined,
): Exclude<InboundWebhookDeliverySelection, null> {
  if (channelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) {
    if (threadId) throw new Error('--thread cannot be combined with --channel direct.');
    return INBOUND_WEBHOOK_DIRECT_CHANNEL;
  }
  if (channelId.startsWith('cht_'))
    throw new Error(
      `${channelId} is a Thread id. Pass its Channel as --channel <chn_id> and the Thread as --thread ${channelId}.`,
    );
  if (threadId?.startsWith('chn_'))
    throw new Error(`${threadId} is a Channel id. Pass it as --channel, and a Thread as --thread.`);
  return threadId ? { channelId, threadId } : { channelId };
}

/**
 * The Topic flags: `--topic` pins a shared Topic, so it implies `--topic-mode reuse`; asking for
 * a new Topic per call while pinning one is a contradiction the server would silently drop.
 */
function topicSettings(
  options: Pick<WebhookSettingsOptions, 'topic' | 'topicMode'>,
  currentMode?: GenericWebhookTopicMode,
): Pick<WebhookSettingsInput, 'topicId' | 'topicMode'> {
  let topicMode = topicModeOf(options.topicMode);
  if (typeof options.topic === 'string') {
    if (topicMode === 'new')
      throw new Error('--topic picks the one shared topic, so it needs --topic-mode reuse.');
    if (!topicMode && currentMode !== 'reuse') topicMode = 'reuse';
  }
  return {
    ...(topicMode && { topicMode }),
    ...(options.topic !== undefined && { topicId: options.topic || null }),
  };
}

/** Turn `lh webhook create` flags into a `inboundWebhook.create` input. */
export function buildCreateInput(agentId: string, options: WebhookSettingsOptions) {
  if (options.thread && !options.channel)
    throw new Error('--thread needs the Channel it belongs to: pass --channel <chn_id> too.');
  const delivery =
    options.channel === false
      ? null
      : options.channel
        ? deliveryOf(options.channel, options.thread)
        : undefined;

  return {
    agentId,
    ...(options.name && { name: options.name }),
    ...(options.instructions && { instructions: options.instructions }),
    ...topicSettings(options),
    ...(options.autoApprove && { autoApprove: true }),
    ...(delivery !== undefined && { delivery }),
  };
}

/**
 * Turn `lh webhook edit` flags into the settings part of an `inboundWebhook.update` input. Only
 * the flags given change; `--no-name`, `--no-instructions`, `--no-topic` and `--no-channel` clear.
 * The current settings settle what the flags leave open: a `--thread` alone stays in the current
 * Channel.
 * Renaming never changes the identifier the agent knows the webhook by.
 */
export function buildUpdateInput(
  current: GenericWebhookSource,
  options: WebhookSettingsOptions,
  branches?: InboundWebhookBranchItem[],
): WebhookSettingsInput {
  let delivery: InboundWebhookDeliverySelection | undefined;
  if (options.channel === false) {
    if (options.thread) throw new Error('--thread cannot be combined with --no-channel.');
    delivery = null;
  } else if (options.channel) {
    delivery = deliveryOf(options.channel, options.thread);
  } else if (options.thread) {
    const soleUnconditionalGroupTarget =
      branches?.length === 1 &&
      branches[0].fallback &&
      branches[0].targets.length === 1 &&
      !branches[0].targets[0].isDirect &&
      !branches[0].targets[0].instructions.trim()
        ? branches[0].targets[0]
        : undefined;
    const currentChannelId = current.delivery?.channelId ?? soleUnconditionalGroupTarget?.channelId;
    if (!currentChannelId)
      throw new Error(
        branches?.length
          ? 'This webhook has conditional or multiple Channel targets: use `lh webhook branch set <id> --channel <chn_id> --thread <cht_id>`.'
          : 'This webhook does not post to a Channel yet: pass --channel <chn_id> with --thread.',
      );
    delivery = deliveryOf(currentChannelId, options.thread);
  }

  const input: WebhookSettingsInput = {
    ...(options.name !== undefined && { name: options.name || null }),
    ...(options.instructions !== undefined && { instructions: options.instructions || null }),
    ...topicSettings(options, current.topicMode),
    ...(options.autoApprove !== undefined && { autoApprove: options.autoApprove }),
    ...(delivery !== undefined && { delivery }),
  };
  if (Object.keys(input).length === 0)
    throw new Error('Nothing to change. Pass at least one option; see: lh webhook edit --help');
  return input;
}
