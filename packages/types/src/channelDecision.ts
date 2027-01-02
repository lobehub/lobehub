import type { BriefDecisionDraft, BriefDecisionPoint, BriefDecisionRef } from './brief/decision';

/**
 * A `decision` message: a round of things an Agent needs its requester to settle, posted with
 * `lobe-channel.requestDecisions`. Each item lives on an entity that can be followed up after the
 * message scrolls away: a call the person makes is a decision Brief (it also shows in the home
 * inbox), a piece of work someone does is a Task. The message only lists them, with a snapshot of
 * each one's state the server keeps current, so every member and older clients read it without
 * loading the entities.
 */

/**
 * - `decide`: the person approves or comments; its entity is a decision Brief.
 * - `execute`: work to hand to an Agent; its entity is a Task, started in a Thread under the card.
 */
export type ChannelDecisionItemKind = 'decide' | 'execute';

/**
 * - `pending`: not handled yet.
 * - `approved` / `commented`: a `decide` item answered with a resolve action / with a comment.
 * - `started`: an `execute` item handed to an Agent; its Thread holds the work.
 * - `done` / `failed`: the Task behind an `execute` item finished or failed.
 */
export type ChannelDecisionItemStatus =
  'approved' | 'commented' | 'done' | 'failed' | 'pending' | 'started';

/**
 * Something only the person can do, away from the app: submit a form, activate a service, pay. A
 * `decide` item carries it, so a client that does not know it still asks its question and the
 * person answers with the same actions.
 */
export interface ChannelDecisionTodo {
  /** What opening `url` does, e.g. "Submit the request". */
  label?: string;
  /** What to bring back once it is done, e.g. "Request ID"; asked for next to the answer. */
  receipt?: string;
  /** The http(s) page where it is done. */
  url?: string;
}

/** Where an item comes from: the Thread whose work waits for its answer. */
export interface ChannelDecisionItemSource {
  /** The Agent that waits there and is woken with the answer. */
  agentId?: string;
  channelId: string;
  threadId: string;
  title: string;
}

export interface ChannelDecisionItemSnapshot {
  /** The Brief action the person picked, for a `decide` item. */
  action?: string;
  /** The answers of a `decide` item, so a card can offer them without loading its Brief. */
  actions?: Pick<ChannelDecisionActionInput, 'key' | 'label' | 'type'>[];
  /** The Agent doing an `execute` item once started. */
  agentId?: string;
  /** The person's comment, for a `decide` item answered with one. */
  comment?: string;
  /** When the item last changed state; absent while pending. */
  handledAt?: string;
  /** An `execute` item's Task reference, e.g. `T-12`. */
  identifier?: string;
  /** The action the Agent advises, for a `decide` item. */
  recommendedAction?: string;
  /** One line under the title. */
  short?: string;
  status: ChannelDecisionItemStatus;
  /** The Thread an `execute` item runs in once started. */
  threadId?: string;
  title: string;
  /** Set when the person has to do it themselves first. */
  todo?: ChannelDecisionTodo;
}

export interface ChannelDecisionItem {
  itemId: string;
  kind: ChannelDecisionItemKind;
  ref: { id: string; type: 'brief' } | { id: string; type: 'task' };
  snapshot: ChannelDecisionItemSnapshot;
  /** The answer goes to this Thread instead of the card, and its work is followed from the card. */
  source?: ChannelDecisionItemSource;
}

export interface ChannelReportStat {
  label: string;
  /** `ok` reads green, `warn` amber, `danger` red. */
  tone?: 'danger' | 'ok' | 'warn';
  value: string;
}

/** One line of what can wait: it opens a page or a Thread, and asks for no answer here. */
export interface ChannelReportLink {
  channelId?: string;
  threadId?: string;
  title: string;
  url?: string;
}

/**
 * What a report says around its items: a decision card with a report reads as the report, and its
 * items are the part that waits for the person.
 */
export interface ChannelDecisionReport {
  /**
   * Which recurring report this is, e.g. `daily`. A new one with the same key, from the same Agent
   * in the same conversation, closes what is still open on the one before.
   */
  key?: string;
  /** What can wait, folded into one line under the items. */
  later?: { items: ChannelReportLink[]; title: string };
  /** The figures, up to four. */
  stats?: ChannelReportStat[];
  /** The state of things in a sentence or two. */
  summary?: string;
}

/** `metadata.decision` of a `decision` message. */
export interface ChannelDecision {
  /**
   * Characters of `content` the Agent wrote; the rest is the plain-text fallback of the items,
   * which a client rendering the card does not show again.
   */
  bodyLength: number;
  items: ChannelDecisionItem[];
  report?: ChannelDecisionReport;
  /** The member the Agent asked: the only one who may settle the items. */
  requesterMemberId: string;
  /** Optional heading over the items. */
  title?: string;
}

/** One action button of a `decide` item. */
export interface ChannelDecisionActionInput {
  key: string;
  label: string;
  /** What picking it means, in one line. */
  note?: string;
  /** What follows once it is picked. */
  points?: BriefDecisionPoint[];
  /** `comment` asks the person for text; defaults to `resolve`. */
  type?: 'comment' | 'resolve';
}

/** One item an Agent sends with `lobe-channel.requestDecisions`. */
export interface ChannelDecisionItemInput {
  /** `decide` only: the buttons; defaults to approve + comment. */
  actions?: ChannelDecisionActionInput[];
  /** `decide` only: the exact text an outward action approving it sends. */
  draft?: BriefDecisionDraft;
  /** `execute` only: the full instruction the Agent doing it receives. */
  instruction?: string;
  kind: ChannelDecisionItemKind;
  /** `decide` only: what happens if the answer is no, the risk and the like, one line each. */
  points?: BriefDecisionPoint[];
  /** `decide` only: the action key the Agent advises. */
  recommendedAction?: string;
  /** `execute` only: Agents suggested for the work, the sender first. */
  recommendedAgentIds?: string[];
  /** `decide` only: the evidence the call rests on. */
  refs?: BriefDecisionRef[];
  /** One line under the title. */
  short?: string;
  /**
   * `decide` only: the Thread whose work waits for the answer (from `listThreads`; `channelId` when
   * it is in another Channel you and the person are both in). The answer is posted there and wakes
   * `agentId`, by default the Agent that last answered there, instead of coming back to you.
   */
  source?: { agentId?: string; channelId?: string; threadId: string };
  /** `decide` only: the Agent's advice in a sentence or two. */
  suggestion?: string;
  /** `decide`: the background the person needs. `execute`: what the work is about. */
  summary?: string;
  /** `decide` only: the A2UI messages of one display-only card, kept as `metadata.surface`. */
  surface?: { operations: Record<string, unknown>[] };
  /** The question to settle, or the work to do. */
  title: string;
  /** `decide` only: the person has to do it themselves, away from the app. */
  todo?: ChannelDecisionTodo;
}

export interface ChannelRequestDecisionsParams {
  /** May be empty with a `report`. */
  items: ChannelDecisionItemInput[];
  report?: ChannelDecisionReport;
  /** Optional heading over the items. */
  title?: string;
}

export interface ChannelRequestDecisionsResult {
  items: { itemId: string; kind: ChannelDecisionItemKind; refId: string }[];
  messageId: string;
}

/** The next thing a followed Thread asks of the person, answered from the card it is shown on. */
export interface ChannelDecisionNext {
  channelId: string;
  /** Absent for a question that can only be answered in its Thread. */
  item?: ChannelDecisionItem;
  messageId: string;
  title: string;
}

/** Where the work behind one item stands now, read from its Thread. */
export interface ChannelDecisionProgress {
  /**
   * Who the item is with: the Agent at work, else the last to speak, else the one that waits.
   * Named here because it need not be a member of the card's own Channel.
   */
  agent?: { avatar: string | null; id: string; name: string };
  itemId: string;
  /** The latest an Agent said there since the card was posted. */
  latest?: { agentId: string; at: string; messageId: string; text: string };
  next?: ChannelDecisionNext;
  /** When the person last wrote there themselves since the card was posted. */
  repliedAt?: string;
  /** The Agent at work there now. */
  workingAgentId?: string;
}
