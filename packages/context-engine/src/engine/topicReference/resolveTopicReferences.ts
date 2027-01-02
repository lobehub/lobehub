import type { TopicReferenceItem } from '../../providers/TopicReferenceContextInjector';
import { truncateSurrogateSafe } from '../../utils/truncateSurrogateSafe';

/**
 * Parsed refer_topic tag info
 */
export interface ParsedTopicReference {
  topicId: string;
  topicTitle?: string;
}

/**
 * Topic lookup result (common interface for both client store and server DB)
 */
export interface TopicLookupResult {
  historySummary?: string | null;
  /** When `historySummary` was written; later messages are not in it. */
  summarizedAt?: string | null;
  title?: string | null;
}

/**
 * Message item returned by lookupMessages
 */
export interface TopicMessageItem {
  content?: string | null;
  createdAt?: Date | number | string | null;
  role: string;
}

/**
 * Messages the stored summary does not cover. The background summary stops
 * following a topic a day after it was created, so a topic that kept going
 * holds newer messages than its summary. Empty when the summary time is unknown.
 */
export const messagesAfterSummary = <T extends { createdAt?: Date | number | string | null }>(
  messages: T[],
  summarizedAt?: string | null,
): T[] => {
  const summarized = summarizedAt ? new Date(summarizedAt).getTime() : Number.NaN;
  if (Number.isNaN(summarized)) return [];

  return messages.filter(
    ({ createdAt }) => !!createdAt && new Date(createdAt).getTime() > summarized,
  );
};

/** Max recent messages to fetch as fallback */
const MAX_RECENT_MESSAGES = 5;
/** Max characters per message content */
const MAX_MESSAGE_LENGTH = 300;

const RAW_TOPIC_ID = /(?:^|\W)tpc_[\dA-Za-z]{8,}(?![\dA-Za-z])/;

/**
 * Whether the messages point at another topic, either through a `<refer_topic>`
 * tag or a raw `tpc_` topic id the user pasted.
 */
export function mentionsTopic(messages: Array<{ content: string | unknown }>): boolean {
  if (parseReferTopicTags(messages).length > 0) return true;

  return messages.some((msg) => {
    const raw = typeof msg.content === 'string' ? msg.content : '';
    return RAW_TOPIC_ID.test(raw.replaceAll('\\_', '_'));
  });
}

/**
 * Parse <refer_topic> tags from message contents
 */
export function parseReferTopicTags(
  messages: Array<{ content: string | unknown }>,
): ParsedTopicReference[] {
  const topicIds = new Set<string>();
  const topicNames = new Map<string, string>();

  for (const msg of messages) {
    // Strip markdown escape backslashes (e.g. \< → <, \_ → _) before parsing
    const raw = typeof msg.content === 'string' ? msg.content : '';
    const content = raw.replaceAll(/\\([<>_*[\]()#`~|])/g, '$1');
    const tagRegex = /<refer_topic\s([^>]*)>/g;
    let tagMatch;
    while ((tagMatch = tagRegex.exec(content)) !== null) {
      const attrs = tagMatch[1];
      const idMatch = /id="([^"]+)"/.exec(attrs);
      const nameMatch = /name="([^"]*)"/.exec(attrs);
      if (idMatch) {
        topicIds.add(idMatch[1]);
        if (nameMatch) topicNames.set(idMatch[1], nameMatch[1]);
      }
    }
  }

  return [...topicIds].map((topicId) => ({
    topicId,
    topicTitle: topicNames.get(topicId),
  }));
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return truncateSurrogateSafe(text, max) + '...';
}

/**
 * User/assistant messages only, the last N, each truncated.
 * Guard typeof: historical messages may carry non-string content
 * (multimodal parts array, null tool turns) — calling `.trim()` on
 * those throws `e.trim is not a function` and kills the whole engine.
 */
const toRecentMessages = (messages: TopicMessageItem[]) =>
  messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .filter((m) => typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_RECENT_MESSAGES)
    .map((m) => ({
      content: truncate((m.content as string).trim(), MAX_MESSAGE_LENGTH),
      role: m.role,
    }));

/**
 * Resolve topic references by looking up each topic via the provided function.
 * Works with both sync (client store) and async (server DB) data sources.
 *
 * When a topic has no historySummary and lookupMessages is provided,
 * fetches the last 5 user/assistant messages as fallback context (each truncated to 300 chars).
 * When the topic went on after its summary was written, the same excerpt of the newer
 * messages comes along with the summary.
 */
export async function resolveTopicReferences(
  messages: Array<{ content: string | unknown }>,
  lookupTopic: (topicId: string) => Promise<TopicLookupResult | null | undefined>,
  lookupMessages?: (topicId: string) => Promise<TopicMessageItem[]>,
): Promise<TopicReferenceItem[] | undefined> {
  const parsed = parseReferTopicTags(messages);
  if (parsed.length === 0) return undefined;

  const refs: TopicReferenceItem[] = [];

  for (const { topicId, topicTitle } of parsed) {
    try {
      const topic = await lookupTopic(topicId);
      const title = topic?.title || topicTitle;

      if (topic?.historySummary) {
        let recentMessages: TopicReferenceItem['recentMessages'];
        if (topic.summarizedAt && lookupMessages) {
          try {
            const newer = toRecentMessages(
              messagesAfterSummary(await lookupMessages(topicId), topic.summarizedAt),
            );
            if (newer.length > 0) recentMessages = newer;
          } catch {
            // the summary alone still helps
          }
        }
        refs.push({
          ...(recentMessages && { recentMessages }),
          summary: topic.historySummary,
          topicId,
          topicTitle: title,
        });
        continue;
      }

      // Fallback: fetch recent messages
      if (lookupMessages) {
        try {
          const recent = toRecentMessages(await lookupMessages(topicId));

          if (recent.length > 0) {
            refs.push({ recentMessages: recent, topicId, topicTitle: title });
            continue;
          }
        } catch {
          // fallthrough to no-context
        }
      }

      refs.push({ topicId, topicTitle: title });
    } catch {
      refs.push({ topicId, topicTitle });
    }
  }

  return refs.length > 0 ? refs : undefined;
}
