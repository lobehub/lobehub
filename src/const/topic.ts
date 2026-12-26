/**
 * Well-known `topic.trigger` values used to segment system-owned topics.
 *
 * `RunTask` is what `TaskRunnerService` writes when starting an agent run for
 * a task; the literal `'task'` is intentional and matches existing DB rows.
 * `Document` marks topics auto-provisioned for an agent ↔ document chat panel
 * (see `agentDocument.getOrCreateChatTopic`); these are surfaced through the
 * document UI and should stay out of the main agent chat history.
 * `GoalSupervision` marks the conversation a goal's supervising agent plans in
 * (and the recovery supervisor's); it is read from the goal page's supervision
 * panel, not from the agent's chat history.
 * `Onboarding` marks the personal onboarding metadata carrier topic used by
 * Understanding and task recommendations; it never holds user chat history.
 * `Channel` marks an agent's execution context for a Channel conversation;
 * its messages are surfaced through the Channel UI.
 * `Webhook` marks a topic a generic inbound webhook call started. Unlike the
 * other triggers it stays in the agent's chat history (marked with the webhook
 * icon): the call is a conversation with the agent that has no other home.
 */
export const TopicTrigger = {
  Channel: 'channel',
  Cron: 'cron',
  Document: 'document',
  Eval: 'eval',
  GoalSupervision: 'goal_supervision',
  Onboarding: 'onboarding',
  RunTask: 'task',
  Webhook: 'webhook',
} as const;

/**
 * Triggers to exclude from the main chat sidebar so system-owned topics
 * (channel runs, cron jobs, evals, onboarding metadata, task runs, doc chats,
 * goal supervision) don't pollute the user's main history. Webhook topics are
 * deliberately not listed: they show in the sidebar with a webhook icon.
 */
export const MAIN_SIDEBAR_EXCLUDE_TRIGGERS: string[] = [
  TopicTrigger.Channel,
  TopicTrigger.Cron,
  TopicTrigger.Document,
  TopicTrigger.Eval,
  TopicTrigger.GoalSupervision,
  TopicTrigger.Onboarding,
  TopicTrigger.RunTask,
];

/**
 * Sources the agent sidebar can show. A topic's source is its `trigger`, with
 * untagged / interactive topics (`null`, `chat`, share-link chats, …) all
 * counting as `chat`.
 *
 * `channel` lists the agent's Channel run topics, which the server adds only when
 * asked (`wantsChannelTopics`): they may be other members' runs.
 */
export type SidebarTopicSource = 'chat' | 'channel' | 'bot' | 'webhook' | 'api' | 'task' | 'eval';

export const SIDEBAR_TOPIC_SOURCES: SidebarTopicSource[] = [
  'chat',
  'channel',
  'bot',
  'webhook',
  'api',
  'task',
  'eval',
];

/** What the sidebar shows until the user picks other sources. */
export const DEFAULT_SIDEBAR_TOPIC_SOURCES: SidebarTopicSource[] = ['chat', 'channel', 'bot'];

/**
 * Triggers that never show in the agent sidebar whatever sources are picked:
 * they have a home of their own (document panel, goal page,
 * onboarding metadata, scheduled-task page).
 */
export const SIDEBAR_HIDDEN_TRIGGERS: string[] = [
  TopicTrigger.Cron,
  TopicTrigger.Document,
  TopicTrigger.GoalSupervision,
  TopicTrigger.Onboarding,
];

/** Selectable sources that map one-to-one to a `topic.trigger` value of a listed topic. */
const TRIGGER_SOURCES: SidebarTopicSource[] = SIDEBAR_TOPIC_SOURCES.filter((s) => s !== 'chat');

/**
 * Keep known sources only, dropping unknown values persisted by older clients.
 * An empty selection falls back to the default.
 */
export const normalizeSidebarTopicSources = (
  sources: readonly string[] | undefined,
): SidebarTopicSource[] => {
  const picked = SIDEBAR_TOPIC_SOURCES.filter((source) => sources?.includes(source));
  return picked.length > 0 ? picked : DEFAULT_SIDEBAR_TOPIC_SOURCES;
};

/** The sources that apply where Channels are off: `channel` is neither offered nor listed. */
export const withoutChannelSource = (
  sources: readonly SidebarTopicSource[],
): SidebarTopicSource[] => {
  const rest = sources.filter((source) => source !== 'channel');
  return rest.length > 0 ? rest : withoutChannelSource(DEFAULT_SIDEBAR_TOPIC_SOURCES);
};

/**
 * Server-side trigger filter for a set of sources. With `chat` picked the list
 * keeps untagged topics, so it excludes what was not picked; without it the
 * list names exactly the picked triggers (`includeTriggers` drops `null`).
 */
export const sidebarTopicTriggerFilter = (
  sources: readonly SidebarTopicSource[],
): { excludeTriggers?: string[]; includeTriggers?: string[] } => {
  if (sources.includes('chat'))
    return {
      excludeTriggers: [
        ...SIDEBAR_HIDDEN_TRIGGERS,
        ...TRIGGER_SOURCES.filter((source) => !sources.includes(source)),
      ],
    };

  return { includeTriggers: TRIGGER_SOURCES.filter((source) => sources.includes(source)) };
};

/**
 * Whether a trigger filter lets Channel run topics through. The server leaves them out of every
 * list unless asked, so a list request states this next to its filter. A request without a filter
 * does not ask for them.
 */
export const wantsChannelTopics = ({
  excludeTriggers,
  includeTriggers,
}: {
  excludeTriggers?: string[];
  includeTriggers?: string[];
}): boolean => {
  if (includeTriggers?.length) return includeTriggers.includes(TopicTrigger.Channel);
  return !!excludeTriggers?.length && !excludeTriggers.includes(TopicTrigger.Channel);
};

/** Client-side mirror of {@link sidebarTopicTriggerFilter}. */
export const matchesTopicTriggerFilter = (
  trigger: string | null | undefined,
  { excludeTriggers, includeTriggers }: { excludeTriggers?: string[]; includeTriggers?: string[] },
): boolean => {
  if (trigger && SIDEBAR_HIDDEN_TRIGGERS.includes(trigger)) return false;
  if (includeTriggers?.length) return !!trigger && includeTriggers.includes(trigger);
  const excluded = excludeTriggers ?? MAIN_SIDEBAR_EXCLUDE_TRIGGERS;
  return !trigger || !excluded.includes(trigger);
};
