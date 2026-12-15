import type { BriefDecisionDraft, BriefDecisionRef } from './brief/decision';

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

export interface ChannelDecisionItemSnapshot {
  /** The Brief action the person picked, for a `decide` item. */
  action?: string;
  /** The Agent doing an `execute` item once started. */
  agentId?: string;
  /** The person's comment, for a `decide` item answered with one. */
  comment?: string;
  /** When the item last changed state; absent while pending. */
  handledAt?: string;
  /** An `execute` item's Task reference, e.g. `T-12`. */
  identifier?: string;
  /** One line under the title. */
  short?: string;
  status: ChannelDecisionItemStatus;
  /** The Thread an `execute` item runs in once started. */
  threadId?: string;
  title: string;
}

export interface ChannelDecisionItem {
  itemId: string;
  kind: ChannelDecisionItemKind;
  ref: { id: string; type: 'brief' } | { id: string; type: 'task' };
  snapshot: ChannelDecisionItemSnapshot;
}

/** `metadata.decision` of a `decision` message. */
export interface ChannelDecision {
  /**
   * Characters of `content` the Agent wrote; the rest is the plain-text fallback of the items,
   * which a client rendering the card does not show again.
   */
  bodyLength: number;
  items: ChannelDecisionItem[];
  /** The member the Agent asked: the only one who may settle the items. */
  requesterMemberId: string;
  /** Optional heading over the items. */
  title?: string;
}

/** One action button of a `decide` item. */
export interface ChannelDecisionActionInput {
  key: string;
  label: string;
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
  /** `decide` only: the action key the Agent advises. */
  recommendedAction?: string;
  /** `execute` only: Agents suggested for the work, the sender first. */
  recommendedAgentIds?: string[];
  /** `decide` only: the evidence the call rests on. */
  refs?: BriefDecisionRef[];
  /** One line under the title. */
  short?: string;
  /** `decide` only: the Agent's advice in a sentence or two. */
  suggestion?: string;
  /** `decide`: the background the person needs. `execute`: what the work is about. */
  summary?: string;
  /** The question to settle, or the work to do. */
  title: string;
}

export interface ChannelRequestDecisionsParams {
  items: ChannelDecisionItemInput[];
  /** Optional heading over the items. */
  title?: string;
}

export interface ChannelRequestDecisionsResult {
  items: { itemId: string; kind: ChannelDecisionItemKind; refId: string }[];
  messageId: string;
}

/** Where a decision Brief or Task came from: `metadata.channel` / `context.channel`. */
export interface ChannelDecisionSource {
  channelId: string;
  itemId: string;
  messageId: string;
  /** `execute` items: Agents suggested for the work. */
  recommendedAgentIds?: string[];
  /** The Thread the message is in, or for a started Task, the Thread its work runs in. */
  threadId?: string;
}

/** Hands an `execute` item to an Agent: the Task starts and a Thread opens under the card. */
export interface ChannelStartDecisionTaskInput {
  agentId: string;
  channelId: string;
  itemId: string;
  messageId: string;
  /** Extra words for the Agent, posted with the instruction. */
  note?: string;
  /** Client retry key. */
  requestKey: string;
}
