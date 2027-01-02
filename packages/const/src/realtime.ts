/**
 * Topics of the per-user change feed. The server names one in `emitChange(topic, recipients)`
 * (or the lower-level `notifyUsers`); the client hub routes the gateway's `user_changed { topic }`
 * to views listening on it. Notices carry no data: a view re-reads through the API.
 */
export const REALTIME_USER_TOPICS = {
  /** An agent the user can see changed: its config, meta, visibility, or it was created or deleted. */
  agents: 'agents',
  /** An agent's documents changed: created, edited, renamed, moved, deleted or restored. */
  agentDocs: 'agentdocs',
  /** Agent Signal receipts were written for one of the user's topics. */
  agentSignal: 'agentsignal',
  /** An agent's own skills changed: created, updated, rolled back, deleted or moved. */
  agentSkills: 'agentskills',
  /** The user's briefs: one was created, read, resolved or deleted. */
  briefs: 'briefs',
  /** A tool approval or question of a run the user can see was answered or stopped. */
  interventions: 'interventions',
  /** A run parked waiting for an LLM call only the user's own client can make. */
  clientLlmWaits: 'clientllmwaits',
  /** A connector or skill connection finished connecting or was removed. */
  connectors: 'connectors',
  /** One of the user's devices came online or went offline. */
  devices: 'devices',
  /** An image, video or music generation the user started settled. */
  generations: 'generations',
  /** A goal the user can see moved: status, graph, clarification, gate or metric. */
  goals: 'goals',
  /** The Home daily brief was generated again. */
  homeBrief: 'homebrief',
  /** The inbox: a notification was delivered, read or archived. */
  notifications: 'notifications',
  /** A run the user can see started, parked or settled (the team board follows the workspace). */
  runs: 'runs',
  /** A task changed status through a step that announces no run (scheduling, review, verify). */
  tasks: 'tasks',
} as const;

/**
 * Every topic name the app may send or hear. Builds that add topics of their own (the Cloud
 * overlay) merge into this interface:
 *
 * ```ts
 * declare module '@lobechat/const' {
 *   interface RealtimeUserTopicMap { contacts: true }
 * }
 * ```
 */
export interface RealtimeUserTopicMap extends Record<
  (typeof REALTIME_USER_TOPICS)[keyof typeof REALTIME_USER_TOPICS],
  true
> {}

export type RealtimeUserTopic = keyof RealtimeUserTopicMap & string;

/** The gateway's pattern for a topic: lowercase, starting with a letter, at most 32 characters. */
const TOPIC_NAME_PATTERN = /^[a-z][a-z0-9]{0,31}$/;

export const isRealtimeUserTopicName = (name: string): boolean => TOPIC_NAME_PATTERN.test(name);
