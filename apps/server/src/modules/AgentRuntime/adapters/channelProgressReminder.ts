import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type { RuntimeAdditionalContextFragment, UIChatMessage } from '@lobechat/types';

const MINUTE = 60_000;

/**
 * How long a Channel run may stay silent before it is reminded: the upper end of the pace its
 * guide sets ("at most one every three to five minutes").
 */
export const PROGRESS_REMINDER_INTERVAL_MS = 5 * MINUTE;

interface ToolCallLike {
  apiName?: string;
  arguments?: string;
  identifier?: string;
}

const isProgressPost = (call?: ToolCallLike | null) => {
  if (call?.identifier !== ChannelIdentifier || call.apiName !== ChannelApiName.postMessage)
    return false;
  try {
    return !!JSON.parse(call.arguments ?? '{}').progress;
  } catch {
    return false;
  }
};

const toTime = (value: unknown) => {
  const time = value ? new Date(value as string).getTime() : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
};

/**
 * When the run last posted a progress update, 0 for never. A refused one counts too: the refusal
 * already told the model when the next may go. Tool rows are flat within a step and folded into
 * their assistant's group once the step is read back.
 */
const lastProgressAt = (messages: UIChatMessage[]) => {
  let latest = 0;
  for (const message of messages) {
    if (message.role === 'tool' && isProgressPost(message.plugin))
      latest = Math.max(latest, toTime(message.createdAt));
    for (const child of message.children ?? [])
      for (const tool of child.tools ?? [])
        if (tool.result && isProgressPost(tool))
          latest = Math.max(
            latest,
            toTime((tool.result as { createdAt?: unknown }).createdAt ?? child.createdAt),
          );
  }
  return latest;
};

interface ChannelProgressReminderInput {
  manifest?: Pick<LobeToolManifest, 'api'>;
  messages: UIChatMessage[];
  now?: number;
  /** When this run started. */
  startedAt?: string;
}

/**
 * Tells a Channel run that the person has heard nothing for a while. A model sees no clock while
 * it works, so the pace in its guide alone never makes it post: an 18-minute run stuck on one file
 * stayed silent to the end. Undefined while no reminder is due, or when the run cannot post one.
 *
 * The minutes move in steps of the interval, so the text repeats byte for byte between them and
 * stays in the prompt cache.
 */
export const channelProgressReminder = ({
  manifest,
  messages,
  now = Date.now(),
  startedAt,
}: ChannelProgressReminderInput): RuntimeAdditionalContextFragment | undefined => {
  const post = manifest?.api.find(({ name }) => name === ChannelApiName.postMessage);
  if (!post?.parameters?.properties?.progress) return;

  const start = toTime(startedAt);
  if (!start) return;
  const intervals = Math.floor(
    (now - Math.max(start, lastProgressAt(messages))) / PROGRESS_REMINDER_INTERVAL_MS,
  );
  if (intervals < 1) return;

  const minutes = (intervals * PROGRESS_REMINDER_INTERVAL_MS) / MINUTE;
  return {
    content: {
      text: `The person has heard nothing from you for over ${minutes} minutes. In this turn, call ${ChannelApiName.postMessage} with progress "update", alone or next to your other calls: one or two lines, in their language. If a step is stuck, say what is stuck and what you are trying instead, as they may know a shortcut; otherwise say what you have found so far. Then go on with the work. Skip it only when this turn is your final answer.`,
      type: 'text',
    },
    placement: 'virtual_tail',
    wrapper: { tag: 'progress_reminder' },
  };
};
