/**
 * Message kinds of a Channel timeline (`channel_messages.kind`), and the `ask` kind: a question
 * an Agent puts to its requester, answered from a card instead of by typing.
 *
 * A kind's payload lives in `metadata` under the kind's own key (`metadata.ask` for `ask`,
 * `metadata.voice` for `voice`); the contact card keeps its earlier `metadata.card`, and the error
 * card `metadata.replyError`. `content` always holds a plain-text fallback (a voice message's
 * transcript), so a client that does not know a kind, the model's history and search all still
 * read it as text.
 */
export const CHANNEL_MESSAGE_KINDS = [
  'text',
  'contact',
  'ask',
  'error',
  'deviceGrant',
  'deviceExecRequest',
  'deviceStreamRequest',
  'agentAccess',
  'voice',
  'digest',
  'decision',
] as const;

/**
 * - `text`: an ordinary message.
 * - `contact`: a person or an Agent shared as a contact card (`metadata.card`).
 * - `ask`: an Agent's question with options (`metadata.ask`).
 * - `error`: a reply that failed, shown as a card in its slot (`metadata.replyError`); the reply
 *   that later succeeds replaces it and its kind.
 * - `deviceGrant`: an Agent's request to use a device (`metadata.deviceGrant`).
 * - `deviceExecRequest`: a member's request, made through their Agent, to run commands on a
 *   workspace device the reader manages (`metadata.deviceExecRequest`).
 * - `deviceStreamRequest`: a colleague asking to watch or control the reader's own computer
 *   (`metadata.deviceStreamRequest`).
 * - `agentAccess`: an Agent asking its owner to let someone use it (`metadata.agentAccess`).
 * - `voice`: a person's recorded voice note (`metadata.voice`, see `ChannelMessageVoice`); the
 *   audio is its one attachment and `content` its transcript, empty when nothing was said.
 * - `digest`: a message only its author reads: every other read of the timeline leaves it out. Either
 *   what they missed while away (`metadata.digest`, see `ChannelDigest`) or a private note, such as
 *   the summary they asked for (`metadata.privateNote`).
 * - `decision`: a round of calls and work an Agent puts to its requester (`metadata.decision`, see
 *   `ChannelDecision`); each item lives on a Brief or a Task.
 */
export type ChannelMessageKind = (typeof CHANNEL_MESSAGE_KINDS)[number];

export interface ChannelAskOption {
  description?: string;
  label: string;
}

export interface ChannelAskQuestion {
  /** Short label shown above the question, e.g. "Focus". */
  header?: string;
  /** Several options may be picked. */
  multiSelect?: boolean;
  options: ChannelAskOption[];
  question: string;
}

/** What an Agent asks with `lobe-channel.askUser`, held on its job until the reply publishes. */
export interface ChannelAskInput {
  questions: ChannelAskQuestion[];
}

/** One question's answer: the labels picked, and/or the person's own words for "Other". */
export interface ChannelAskAnswerItem {
  other?: string;
  selected: string[];
}

/**
 * - `pending`: waiting for the requester.
 * - `answered`: the requester answered from the card.
 * - `closed`: the run it held moved on without the card's answer (answered in the topic, timed
 *   out, or ended); it can no longer be answered.
 */
export type ChannelAskStatus = 'answered' | 'closed' | 'pending';

/**
 * A question a heterogeneous Agent (Claude Code on a device) asked while its run is blocked on it.
 * The answer goes back to that run instead of waking the Agent with a new request.
 */
export interface ChannelAskIntervention {
  operationId: string;
  toolCallId: string;
}

/** `metadata.ask` of an `ask` message. */
export interface ChannelAsk extends ChannelAskInput {
  answer?: {
    /** One entry per question, in order. */
    answers: ChannelAskAnswerItem[];
    answeredAt: string;
    memberId: string;
    /** The person's message carrying the answer, a reply to the question. */
    messageId?: string;
  };
  /**
   * Characters of `content` the Agent wrote; the rest is the plain-text fallback of the
   * questions, which a client rendering the card does not show again.
   */
  bodyLength: number;
  /** Set when a blocked run asked it: the answer resumes that run. */
  intervention?: ChannelAskIntervention;
  /** The member whose request the Agent was answering: the only one who may answer. */
  requesterMemberId: string;
  status: ChannelAskStatus;
}
