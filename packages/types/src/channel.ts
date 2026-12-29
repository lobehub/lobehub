import type { LobeAgentConfig } from './agent';
import {
  EXTERNAL_AGENT_TYPES,
  LocalExecutionHeterogeneousAgentTypeSchema,
} from './agent/heterogeneousAgent';
import type { ChannelAgentAccessCard } from './agentAccess';
import type { AgentShareVisitorContext } from './agentRuntime';
import type { ChannelAsk, ChannelMessageKind } from './channelAsk';
import type { ChannelMessageCredential } from './channelCredential';
import type { ChannelDecision } from './channelDecision';
import type { ChannelPublicMember } from './channelMember';
import type {
  ChannelConnectorRequest,
  ChannelDeviceExecRequestCard,
  ChannelDeviceGrantCard,
  ChannelMessageSurface,
} from './channelMessageCard';
import type { ChannelPinnedMessage } from './channelPin';
import type { ChannelMessageVoice } from './channelVoice';
import type { ContactCard, ContactCardType, ContactUserProfile } from './contact';
import type { UIChatMessage } from './message/ui/chat';
import type { BotWakeKind } from './signal';
import type { WorkSummaryItem } from './work';

/**
 * Channel: a shared conversation where people and Agents talk together.
 *
 * Public content lives in channel_messages. Channel jobs trigger ordinary Agent topics
 * and operations; the internal transcript stays separate from the public timeline.
 */

/**
 * External agents (`openclaw`, `hermes`, `external`) run on their own host, so a Channel seats
 * them without a device or working directory; the run routes to that host as an ordinary one does.
 */
const EXTERNAL_RUNTIMES = EXTERNAL_AGENT_TYPES;

/**
 * Runtimes a Channel can seat: every runtime an Agent can have, derived rather than listed.
 * LobeHub's own `native` loop, every heterogeneous runtime that executes on its user's machine
 * and every external agent. A new runtime joins Channels when it joins the registry.
 */
export const CHANNEL_RUNTIMES = [
  'native',
  ...LocalExecutionHeterogeneousAgentTypeSchema.options,
  ...EXTERNAL_RUNTIMES,
] as const;

export type ChannelRuntime = (typeof CHANNEL_RUNTIMES)[number];

/** Discoverability inside a workspace. Ignored for personal channels (`workspace_id IS NULL`). */
export type ChannelVisibility = 'private' | 'public';

/**
 * Channel lifecycle. Orthogonal to the recycle bin: archiving keeps a channel for good, while
 * a trashed one is purged once its retention expires.
 * - `active`: listed and open to messages and Agent work.
 * - `archived`: finished but kept. Readable and searchable, out of the active list, closed to
 *   messages and Agent work until an admin unarchives it.
 */
export type ChannelStatus = 'active' | 'archived';

/**
 * Thread lifecycle, orthogonal to the recycle bin like `ChannelStatus`.
 * - `active`: open to replies and Agent work.
 * - `archived`: readable history, out of Agent context. It still holds its root message, so
 *   unarchiving brings the same Thread back.
 */
export type ChannelThreadStatus = 'active' | 'archived';

export type ChannelMemberActorType = 'agent' | 'user';

/** Role of a human member. Agent members carry no role. */
export type ChannelMemberRole = 'admin' | 'member' | 'owner';

/**
 * Membership state. A former member keeps its row, so jobs, mentions, Thread followers and
 * authored messages still resolve.
 * - `active`: in the channel.
 * - `left`: the person left on their own.
 * - `removed`: an admin removed the person or Agent.
 * - `temporary`: an Agent its person @mentioned in their direct conversation with another Agent.
 *   It answers there without joining: it is no member, and only what @mentions it or is said in a
 *   Thread of its own reaches it.
 * Either former state can be added back.
 */
export type ChannelMemberStatus = 'active' | 'left' | 'removed' | 'temporary';

/** Channel-specific execution environment; Agent settings always come from the Agent. */
export interface ChannelMemberConfig {
  deviceId?: string;
  /**
   * User whose device runs this member. Device calls route by this id, never by the channel
   * creator, so a workspace channel can use another member's device after its owner approves.
   */
  deviceOwnerId?: string;
  /**
   * The Agent stays quiet here: nothing reaches it unless a person @mentions it, and it cannot
   * post on its own. Kept beside the environment and reply strategy, never part of execution.
   */
  muted?: boolean;
  /**
   * This member's own reply strategy, over the channel's `ChannelConfig.wake`. Parsed by the
   * shared wake schema; never part of the execution environment.
   */
  wake?: Record<string, unknown>;
  /** Set only from a device's canonical-path acknowledgement before claiming work. */
  workingDirectory?: string;
}

/**
 * Channel-wide settings a member configures and the server validates, unlike `ChannelMetadata`.
 * Agent members can override them in `ChannelMemberConfig`; NULL means every default applies.
 */
export interface ChannelConfig {
  /** How Agents decide to answer unaddressed messages; parsed by the shared wake schema. */
  wake?: Record<string, unknown>;
}

/**
 * A git worktree a member's conversation branch moved into when another run held its
 * configured directory. Cut from that directory's HEAD; the branch keeps working there until
 * the member's environment changes.
 */
export interface ChannelMemberWorktree {
  branch: string;
  deviceId: string;
  /** Absolute path under `~/.lobehub/worktrees/`, see `deriveWorktreePath`. */
  path: string;
  /** The member's configured directory it was cut from. */
  sourceDirectory: string;
}

/** Free-form member state that does not need its own column. */
export type ChannelMemberMetadata = Record<string, unknown> & {
  /** The member who added this one; absent when they joined on their own or before it was kept. */
  invitedBy?: string;
  /**
   * This person turned off their own push notifications for the Channel. Agents still reply;
   * that is the Agent member's `config.muted`.
   */
  notificationsMuted?: boolean;
  /**
   * Agent members only: the owner of this private workspace Agent opened it to everyone in this
   * Channel, and nowhere else. It answers the others as its owner.
   */
  openedBy?: string;
  /**
   * The member is timed out here until this ISO time, or for good when `'permanent'`: it cannot
   * post or react, and an Agent is not woken, not even by an @mention. An admin sets and clears
   * it; a past time has simply lapsed and needs no cleanup. Kept here, not in `config`, because a
   * person's member row carries no config.
   */
  timeoutUntil?: string;
  /**
   * Worktrees per conversation branch that were dropped because their folder disappeared from
   * the device. The next worktree for that branch gets a new git branch name, since the old
   * branch still exists and `git worktree add -b` refuses it.
   */
  worktreeDrops?: Record<string, number>;
  /** Worktree per conversation branch: a Thread id, or `main` for the main timeline. */
  worktrees?: Record<string, ChannelMemberWorktree>;
  /** The configured directory could not host a worktree (e.g. not a git repo); retried later. */
  worktreeUnavailable?: { at: string; deviceId: string; sourceDirectory: string };
};

/** Free-form channel state that does not need its own column. */
export type ChannelMetadata = Record<string, unknown> & {
  /**
   * The Channel a project starts with. Clients show it under the project's name (see
   * `ChannelListItem.displayTitle`) while its own `title` stays as stored; renaming keeps the mark.
   */
  projectDefault?: boolean;
};

/** Free-form grant state that does not need its own column. */
export type ChannelMemberGrantMetadata = Record<string, unknown>;

/** Free-form Thread state that does not need its own column. */
export type ChannelThreadMetadata = Record<string, unknown>;

/**
 * The card an Agent's message carries in its reply slot after the reply failed. Its full shape
 * (failure kinds, actions, the classified error) belongs to the deployment that writes it, so it
 * can grow without a release of these types; they name only what every reader keys on.
 */
export interface ChannelReplyErrorRef {
  /** The failed job; its retry and resume take this id. */
  jobId: string;
  /** One sentence explaining what happened. */
  summary: string;
}

/** A serialized editor document (Lexical `{ root }`), as the composer that wrote a message had it. */
export type ChannelMessageEditorData = { root: Record<string, unknown> } & Record<string, unknown>;

/** Free-form public message state that does not need its own column. */
export type ChannelMessageMetadata = Record<string, unknown> & {
  /** Bound by the server to the share and scope shown at send, never a choice of payer. */
  acknowledgedShare?: { shareId: string; workspaceId: string | null };
  /** Present while an Agent's reply slot shows why its reply failed. */
  replyError?: ChannelReplyErrorRef;
};

/** @deprecated The card's full shape lives with the deployment that writes it; it leaves here next. */
export * from './channelReplyError';

/**
 * The Agent that posted a request in its own Channel on its requester's behalf (a Thread it
 * opened, a steer, a scheduled report). The person stays the sender and execution identity; this
 * only says which Agent posted it.
 */
export interface ChannelMessageVia {
  agentId: string;
  name: string;
}

/**
 * `metadata.receipt` of a request that brings another Channel's reply back to the Agent that
 * relayed the original message. Its `via` names the Agent that answered.
 */
export interface ChannelMessageReceipt {
  /**
   * The other Agent of a conversation between Agents: the one whose answer an Agent's report
   * brings back, or the one an Agent's reply says it asked. Absent on a relay receipt, which
   * names that Agent in `via`.
   */
  agent?: { agentId: string; name: string };
  channelId: string;
  channelTitle: string;
  /** The published reply in that Channel, or the ask on an Agent's reply that asked. */
  messageId: string;
}

/**
 * A receipt as one reader sees it. The Channel it links to may be closed to them: a conversation
 * between Agents belongs only to the person they asked for, so other members of the Channel the
 * report lands in see it without a way in.
 */
export interface ChannelPublicMessageReceipt extends ChannelMessageReceipt {
  /** The Agent it was with, with its current avatar (null once deleted). */
  agent?: ChannelMessageReceipt['agent'] & { avatar?: string | null };
  /** Whether the reader is an active member of the linked Channel. Absent without a reader. */
  canOpen?: boolean;
  /**
   * The person a conversation between Agents belongs to: the requester the asking Agent worked
   * for. Null on a relay receipt or when the conversation is gone.
   */
  requesterUserId?: string | null;
}

/**
 * `metadata.postedFor` of an Agent's post (`lobe-channel.postMessage`) somewhere the person who
 * asked for it is not: a shared Agent's post for a visitor in one of its owner's Channels, or any
 * Agent's post in another person's direct conversation with it. Who asked, and, when they asked in
 * a public Channel, a link back to it. Shown after the author's name, as "sent at <name>'s
 * request"; the Agent reads it as `for` in its context, so a reply there goes back to them.
 */
export interface ChannelMessagePostedFor {
  name: string;
  /**
   * The conversation they asked in, whatever its visibility, so the Agent woken by a reply to the
   * post passes it on there instead of to their direct conversation. Read only by the Agent; never
   * sent to people's clients. Absent when they asked in their direct conversation with the Agent,
   * which `userId` already reaches.
   */
  origin?: { channelId: string; threadId: string | null };
  /** Where they asked; set only when that Channel is public, so its readers can open it. */
  source?: { channelId: string; title: string; url: string };
  userId: string;
}

/** Effective Agent settings and Channel environment, frozen once when a job is claimed. */
/**
 * Another person's Agent reached through the requester's contact entry and its link share. The
 * run executes as the Agent's owner under the share's limits; the topic is the owner's, tagged
 * with the requester as its sender.
 */
export interface ChannelSharedAgentAccess {
  ownerId: string;
  shareId: string;
  visitorScope?: AgentShareVisitorContext['visitorScope'];
  /** The Agent's scope, which the run and its topic use; not the Channel's. */
  workspaceId: string | null;
}

export interface ChannelExecutionConfig extends LobeAgentConfig, ChannelMemberConfig {
  provider: string;
  runtime: ChannelRuntime;
  /** Set when the Agent belongs to someone else and is used through its share. */
  share?: ChannelSharedAgentAccess;
  /** Set when the run works in its branch's worktree; `workingDirectory` is then that worktree. */
  worktreeBranch?: string;
}

/**
 * - `directed`: carried explicit @mentions; jobs were created in the send transaction.
 * - `pending`: waiting for the decision model to pick responders.
 * - `assigned`: the decision model (or the no-model fallback) picked at least one Agent.
 * - `unassigned`: routing could not complete; no Agent was woken and the user may retry.
 * - `skipped`: the decision model decided nobody needs to reply. Not a failure.
 * - `reply`: an Agent's published reply; replies never enter routing.
 */
export type ChannelMessageRoutingStatus =
  'assigned' | 'directed' | 'pending' | 'reply' | 'skipped' | 'unassigned';

/**
 * - `explicit`: recipients came from @mentions, Thread followers or a bound direct Agent.
 * - `decision`: recipients came from a `decide()` call.
 * - `fallback`: no decision model is configured, so every available Agent was picked.
 */
export type ChannelMessageRoutingSource = 'decision' | 'explicit' | 'fallback';

/**
 * - `queued`: waiting at the member's FIFO.
 * - `running`: claimed; its operation carries the execution status.
 * - `completed`: the final reply was published.
 * - `failed`: ended without a publishable reply, or its execution failed or became unknown.
 * - `cancelled`: stopped, or it can never run (requester left, environment switched).
 * - `silent`: a `followup` wake the Agent chose not to answer (`NO_REPLY`). Settled, not failed.
 * - `merged`: queued behind an earlier request from the same person and answered in that run;
 *   the run's manifest lists it in `requestMessageIds`.
 */
export type ChannelJobStatus =
  'cancelled' | 'completed' | 'failed' | 'merged' | 'queued' | 'running' | 'silent';

/**
 * Why a job was woken, frozen when it is delivered.
 *
 * - `mention`: someone addressed the member (an @mention, a reply, the paired Agent of a direct
 *   conversation) or routing chose it; it owes an answer.
 * - `followup`: nobody addressed it; speaking is optional and it may end in `silent`.
 *
 * The details are what the woken Agent is told about the wake.
 */
export interface ChannelJobWake {
  /**
   * The member whose reply to the same message this wake waits for: the message's one primary
   * responder. The job starts only after that member's job settles, with its reply in the prompt,
   * so it can stay silent when the reply already covers the request.
   */
  afterMemberId?: string;
  /** The message falls within the member's duties (`helpful`: it can settle an open question). */
  duty?: { helpful?: boolean; matched?: string };
  /** The member spoke here lately and this message followed. */
  followup?: {
    participants: { isBot: boolean; isOwner: boolean; name: string }[];
    score?: number;
  };
  kind: BotWakeKind;
  /** The message says the member's name without @-mentioning it. */
  named?: boolean;
  /** The rule that woke it, as the decision row records it. */
  reason?: string;
}

/** Why a queued job cannot start yet. Typed so clients never infer it from error text. */
export type ChannelJobBlockCode =
  /** The requester may not use the Agent: its owner was asked, or declined (a failed job). */
  | 'access_denied'
  | 'access_request_pending'
  /** A deferred `followup` waiting for the message's primary responder to settle. */
  | 'awaiting_primary'
  | 'device_approval_pending'
  | 'device_offline'
  | 'device_required'
  | 'directory_locked'
  /**
   * The member's Agent reads its work from an inbox (it runs on its own platform): the request is
   * delivered there and not read yet, or read (`inbox_seen`) and not being worked on. Waiting on
   * that Agent is never a failure; it shows as working only while the Agent reports typing.
   */
  | 'inbox_pending'
  | 'inbox_seen'
  | 'member_busy'
  | 'topic_awaiting_human'
  | 'topic_busy'
  | 'unavailable'
  /** The Workspace already runs as many tasks at once as it may; the job starts when one ends. */
  | 'workspace_busy'
  | 'workspace_changed';

/** Approval of a member that executes on someone's personal device (or a private shared one). */
export type ChannelMemberGrantStatus = 'approved' | 'pending' | 'rejected' | 'revoked';

export type ChannelMemberGrantRevokeReason = 'device_owner_left' | 'revoked_by_owner';

/**
 * An Agent owner's consent for other people in a Channel to run their Agent, billed to the owner.
 * Its scope narrows from the whole Channel to one person, one Thread, or one person in one Thread.
 */
export type ChannelAgentGrantStatus = 'approved' | 'pending' | 'rejected' | 'revoked';

export type ChannelAgentGrantRevokeReason =
  'agent_removed' | 'grantee_left' | 'owner_left' | 'revoked_by_owner';

export type ChannelAgentGrantMetadata = Record<string, unknown>;

/**
 * A Channel member authorizing an Agent's credential request with a private key from their own
 * vault. The value stays in the grantor's vault and is resolved at run time.
 * - `once`: only the run(s) answering that card's continue message; never expires.
 * - `thread`: this Agent in this Thread, woken by any member.
 * - `channel`: this Agent in this Channel (main timeline and its Threads), woken by any member.
 * - `agent`: this Agent in any Channel the grantor is an active member of, woken by any member.
 */
export const CHANNEL_CREDENTIAL_GRANT_SCOPES = ['once', 'thread', 'channel', 'agent'] as const;
export type ChannelCredentialGrantScope = (typeof CHANNEL_CREDENTIAL_GRANT_SCOPES)[number];

export type ChannelCredentialGrantRevokeReason =
  'agent_deleted' | 'agent_removed' | 'credential_deleted' | 'credential_rotated' | 'grantor';

export interface ChannelContextMessage {
  /** `id` is the actual user/Agent id, or NULL after author deletion. */
  author: { id: string | null; name: string; type: ChannelMemberActorType };
  content: string;
  /** When it was sent, ISO 8601 in UTC. */
  createdAt?: string;
  credentials?: ChannelMessageCredential[];
  /** Stable references; URLs and document contents are resolved at execution time. */
  fileIds?: string[];
  id: string;
  /** Set on an Agent's post made at someone's request (`metadata.postedFor`). */
  postedFor?: Pick<ChannelMessagePostedFor, 'name' | 'origin' | 'userId'>;
  /** Set on a request that brings another Channel's reply back to the relaying Agent. */
  receipt?: ChannelMessageReceipt;
  replyToId?: string | null;
  sequence: number;
  threadId: string | null;
  /** Set on a request an Agent relayed for its author. */
  via?: ChannelMessageVia;
  /** Set on a voice message, whose `content` is the transcript of its attached recording. */
  voice?: Pick<ChannelMessageVoice, 'durationMs'>;
}

/**
 * Read-only history of the current Channel operation. The model may name only another Thread of it,
 * or a conversation between Agents its requester and Agent belong to; never an arbitrary Channel.
 */
export interface ChannelReadMessagesParams {
  /** Exclusive sequence cursor returned by the preceding page. */
  beforeSequence?: number;
  /**
   * A conversation between Agents the calling Agent took part in (a message's
   * `receipt.channelId`), read live as the run's requester when it is that conversation's person.
   * Omit for the run's own Channel.
   */
  channelId?: string;
  limit?: number;
  /**
   * Another Thread of the current Channel (from `listThreads`), or of `channelId`, read live up
   * to its latest message instead of the run's request cutoff. Omit for the run's own conversation.
   */
  threadId?: string;
}

export interface ChannelReadMessageParams {
  /** The conversation between Agents `readMessages({ channelId })` returned the message from. */
  channelId?: string;
  messageId: string;
  /** Character offset for reading a long message without flooding the context. */
  offset?: number;
  /** The Thread `readMessages({ threadId })` returned the message from. */
  threadId?: string;
}

export interface ChannelHistoryMessage extends ChannelContextMessage {
  contentLength: number;
  truncated: boolean;
}

export interface ChannelHistoryPage {
  cutoffSequence: number;
  messages: ChannelHistoryMessage[];
  nextBeforeSequence: number | null;
}

/** Channels the run's requester belongs to, to find where to reach another Agent. */
export interface ChannelListChannelsParams {
  /** Only Channels where this Agent is an active member. */
  agentId?: string;
  limit?: number;
  /** Case-insensitive match on the Channel title or an Agent member's name. */
  query?: string;
}

export interface ChannelDirectoryEntry {
  agents: Array<{ agentId: string; description: string | null; name: string }>;
  /** The Channel this run answers in. */
  current: boolean;
  id: string;
  /**
   * `direct`: one person and its bound Agent; `agents`: where two of the person's Agents ask each
   * other; `group`: everything else.
   */
  kind: 'agents' | 'direct' | 'group';
  /**
   * The people in it, by the names the Channel shows, so an Agent finds where it reaches someone,
   * or posts to one of them directly by `userId`.
   */
  people?: Array<{ name: string; userId: string }>;
  projectId: string | null;
  title: string;
}

export interface ChannelDirectoryPage {
  channels: ChannelDirectoryEntry[];
  /** More Channels matched than were returned; narrow with `query` or `agentId`. */
  hasMore: boolean;
}

/** A request one Agent writes to another in the conversation between the two Agents. */
export interface ChannelSendMessageParams {
  /** The one Agent to ask; ask several with one call each. */
  agentIds: string[];
  /** Only a hint of where the person reaches the Agent, whose environment it keeps. */
  channelId?: string;
  content: string;
}

export interface ChannelSentMessage {
  agents: Array<{ agentId: string; name: string }>;
  channelId: string;
  channelTitle: string;
  messageId: string;
  /** Link to the Channel the message was posted in, for the reply that mentions it. */
  url: string;
}

/** Threads of the current Channel, to see what runs in them and act on one. */
export interface ChannelListThreadsParams {
  /** Only Threads where you (the calling Agent) have a queued or running reply. */
  activeOnly?: boolean;
  /** Exclusive cursor: the threadId a previous page ended on (`nextBefore`). */
  before?: string;
  limit?: number;
}

/** One step of a running reply, read from its conversation: what it is doing right now. */
export interface ChannelThreadRunActivity {
  at: string;
  role: string;
  /** Text excerpt of the step. */
  text?: string;
  /** Tool calls of the step, as `identifier.apiName`. */
  tools?: string[];
}

/** A reply of the calling Agent in a Thread. */
export interface ChannelThreadRun {
  /** Latest steps of a running reply you can see (your requester's own run); newest last. */
  activity?: ChannelThreadRunActivity[];
  createdAt: string;
  /** The request it answers, excerpted. */
  request: string;
  /** Who asked for it. */
  requester: string;
  /** `queued` / `running` still go on; the rest have ended. */
  status: ChannelJobStatus;
  /** Steps taken so far, when known. */
  stepCount?: number | null;
}

export interface ChannelThreadSummary {
  /** The Thread this run answers in. */
  current: boolean;
  /** Latest message in the Thread, excerpted. */
  lastMessage: { author: string; content: string; createdAt?: string } | null;
  messageCount: number;
  /** The root message on the main timeline, excerpted: what the Thread is about. */
  root: string;
  /** Your latest reply in this Thread, if any. */
  run: ChannelThreadRun | null;
  status: ChannelThreadStatus;
  threadId: string;
  /** Explicit short title set on the Thread, if any. */
  title?: string | null;
}

/** Opens a new Thread in the current Channel and gives an Agent its first request there. */
export interface ChannelCreateThreadParams {
  /** Agent to answer in the Thread; defaults to you. Must be an Agent member of this Channel. */
  agentId?: string;
  /** The request, self-contained: the Thread's run sees the Thread, not your conversation. */
  content: string;
  /** Short title, posted as the Thread's root on the main timeline. */
  title: string;
}

export interface ChannelCreatedThread {
  agent: { agentId: string; name: string };
  messageId: string;
  threadId: string;
  title: string;
}

/** Moves messages already on the main timeline into a Thread under the earliest of them. */
export interface ChannelGatherThreadParams {
  /**
   * Your requester's messages and your replies to them. Omit for this exchange: their latest
   * messages to you and what you answered.
   */
  messageIds?: string[];
  /** The person asked for it, which allows it where Agents may not open Threads on their own. */
  requested?: boolean;
  /** Short title for the Thread. */
  title: string;
}

export interface ChannelGatheredThread {
  /** How many messages moved; the earliest one stays on the main timeline and is not counted. */
  moved: number;
  threadId: string;
  title: string;
}

/** Renames an existing Thread in the current Channel. */
export interface ChannelRenameThreadParams {
  /** Thread to rename (from `listThreads`); omit to rename the Thread you are answering in. */
  threadId?: string;
  /** New short title for the Thread. */
  title: string;
}

export interface ChannelRenamedThread {
  threadId: string;
  title: string;
}

export interface ChannelThreadPage {
  hasMore: boolean;
  /** Cursor for the next older page: the last threadId here. `null` when this is the last page. */
  nextBefore: string | null;
  threads: ChannelThreadSummary[];
}

export interface ChannelHistoryMessageDetail {
  attachments?: Array<{ fileType: string; id: string; name: string; size: number; url: string }>;
  message: ChannelHistoryMessage;
  nextOffset: number | null;
  offset: number;
}

/**
 * Frozen conversation scope. Only requestMessageId is delivered eagerly; history tools may
 * read the entire branch up to cutoffSequence.
 */
export interface ChannelInputManifest {
  /** Immutable at claim time; later public messages belong to the next run. */
  cutoffSequence: number;
  /**
   * A deferred `followup` (see `ChannelJobWake.afterMemberId`): the reply the primary responder
   * published to the same request, delivered with the request even though it is past the cutoff.
   */
  primaryReplyMessageId?: string;
  /** The member that triggered this run; its user is the execution identity. */
  requesterMemberId: string;
  /** The last request this run answers; with a merged batch, the newest of them. */
  requestMessageId: string;
  /**
  /**
   * Every request this run answers, oldest first, when the requester sent several in a row
   * while the member was busy: their queued jobs settle as `merged` into this one. Absent for
   * a single request.
   */
  requestMessageIds?: string[];
  /**
   * Set when the run resumes a failed reply in the same topic (`resumeJob`), so the run gets a
   * short continuation prompt and the runtime resumes its session.
   */
  resumed?: boolean;
  /** Fixed at claim time. */
  self: { agentId: string; memberId: string; name: string };
  /**
   * Set when the Agent answers without being a member (`ChannelMemberStatus` `temporary`). It reads
   * the conversation from `fromSequence` on, a few messages before the request, and the whole of a
   * Thread that is its own. `hostName` is the Agent whose direct conversation it is.
   */
  temporary?: { fromSequence: number; hostName: string | null; ownThread: boolean };
  threadId: string | null;
  /** Main-channel prefix visible to this branch; null for main. */
  threadRootSequence: number | null;
}

/** Flat audit payload: routing decisions, claims, stops, isolation reasons. */
export type ChannelAuditDetails = Record<string, boolean | number | string | string[] | null>;

/** A member pictured in a Channel's list avatar. */
export interface ChannelAvatarMember {
  actorType: ChannelMemberActorType;
  avatar: string | null;
  backgroundColor: string | null;
  /** The Agent id or user id; seeds a generated avatar when there is no image. */
  id: string;
  name: string | null;
}

/** A Channel's newest message as its list row previews it. */
export interface ChannelLastMessage {
  /**
   * An Agent's access request card with its request's current status, for the Agent's owner, so
   * a list can read "Allowed …" once it was answered; null for any other message or reader.
   */
  agentAccess?: ChannelAgentAccessCard | null;
  /**
   * The first attachment's MIME type and how many there are, so a message of only an image
   * still has a preview line; null without attachments.
   */
  attachments: { count: number; fileType: string } | null;
  /** Who sent it, so a list can read "Me: …" or "Alice: …"; `id` is null after deletion. */
  author: { id: string | null; name: string | null; type: ChannelMemberActorType };
  /** A shared contact card, so a list can localize "[Contact card] …" instead of the stored text. */
  card?: { name: string | null; type: ContactCardType } | null;
  content: string;
  createdAt: Date;
  /**
   * What the message is, so a list can mark a voice message (`[Voice] 0:12`) or a card. Absent on
   * older payloads.
   */
  kind?: ChannelMessageKind;
  /**
   * An Agent's acknowledgement posted before its run ("got it, checking the logs first"): it says
   * the work started, not what came of it, so it raises no desktop notification.
   */
  opening?: boolean;
  /**
   * The Thread it was posted in, named by its title or else the first line of its root message;
   * null for the main conversation.
   */
  thread: { id: string; title: string | null } | null;
  /** A voice message's length; its `content` is the transcript. Null for any other message. */
  voice?: Pick<ChannelMessageVoice, 'durationMs'> | null;
}

/** The newest message in a Thread that @mentions the caller. */
export interface ChannelThreadMention {
  createdAt: Date;
  threadId: string;
}

/** Public client projection. No execution configuration, private topic or draft fields. */
export interface ChannelListItem {
  /** The bound Agent of a direct conversation; null for a group. */
  agentId: string | null;
  /**
   * Every active Agent member, oldest first, so a page about one Agent can list the Channels it
   * takes part in; set by the Channel list.
   */
  agentIds?: string[];
  /**
   * A group Channel's custom picture, an emoji or an image URL, set in its settings. It wins over
   * the derived avatar (project logo, members, "#"); null or absent keeps the derived one.
   */
  avatar?: string | null;
  /** Server-computed for the current member. */
  canDelete: boolean;
  /**
   * Server-computed: every member may invite people, and Agents as `ChannelRepository.addAgent`
   * allows; a reader who has not joined may not, nor a shared Agent's visitor. Absent on older
   * payloads, where `canDelete` decided it.
   */
  canInvite?: boolean;
  createdAt: Date;
  /**
   * What clients show as the Channel's name, computed by the server on every read: the project's
   * name for a project's default Channel (`metadata.projectDefault`, or an unmarked `General`
   * Channel from before the mark in a project without a marked one) while that project is live
   * and named, otherwise `title`. Clients only read it; renaming still edits `title`.
   */
  displayTitle: string;
  /**
   * Server-computed: the caller sits in this workspace group as an external member, a person
   * from outside the workspace a member brought in. They archive only the Threads they opened.
   * Absent on older payloads.
   */
  external?: boolean;
  /**
   * The caller hid the conversation from their list; new activity brings it back. Set by the
   * Channel list. Personal: other members never see it.
   */
  hidden?: boolean;
  id: string;
  /**
   * False for a project Channel the caller can read through the project but has not joined; it
   * belongs in that project's list only. Absent means joined.
   */
  joined?: boolean;
  /** The newest message, Threads included, cut for a preview; set by the Channel list. */
  lastMessage?: ChannelLastMessage | null;
  /**
   * The caller's read position, which `unreadCount` and `mentionCount` count from; set by the
   * Channel list. Opening the main conversation moves it past every Thread message too.
   */
  lastReadSequence?: number;
  /**
   * The first members besides the caller, oldest first, for a group Channel's list avatar;
   * set by the Channel list.
   */
  memberAvatars?: ChannelAvatarMember[];
  /**
   * The caller's own role here; null for an open project Channel they have not joined. Set by the
   * Channel list. Everyone but the owner may leave a group Channel.
   */
  memberRole?: ChannelMemberRole | null;
  /** Unread messages, Threads included, that @mention the caller; set by the Channel list. */
  mentionCount?: number;
  /**
   * The caller turned off their own push notifications here, so a client leaves it out of the
   * app badge too; set by the Channel list and detail. Personal: other members never see it, and
   * Agents still reply.
   */
  notificationsMuted?: boolean;
  /**
   * On a conversation between two people, the other person (relative to the viewer), who is also
   * the only entry of `memberAvatars`; null otherwise.
   */
  peerUserId?: string | null;
  /**
   * When the caller pinned the conversation atop their own list, null when not pinned; set by the
   * Channel list. Personal: other members never see it.
   */
  pinnedAt?: Date | null;
  /**
   * Server-computed: the Channel its project started with (`metadata.projectDefault`). Set by the
   * Channel list; absent on older payloads and on default Channels from before the mark.
   */
  projectDefault?: boolean;
  /** The project the channel is grouped under; null for a standalone channel. */
  projectId: string | null;
  /**
   * The caller's own private name for the conversation, which clients show in place of
   * `displayTitle`; null when they set none. Set by the Channel list and detail for a member.
   * Personal: other members never see it.
   */
  remark?: string | null;
  /**
   * Main-conversation replies still pending (queued, running, or stopping), so a list row can
   * show them without loading the conversation; set by the Channel list.
   */
  replyJobs?: ChannelReplyJob[];
  /**
   * The caller's own sidebar section holding the conversation; null keeps it in the built-in one.
   * Set by the Channel list. Personal: other members never see it.
   */
  sectionId?: string | null;
  sequence: number;
  /**
   * A direct conversation with another person's Agent, reached through the caller's contact entry
   * and its share; pictured by `memberAvatars`, since the caller has no sidebar row for it.
   */
  sharedAgent?: boolean;
  /**
   * On a `sharedAgent` conversation, the share's custom slug or else its id: the Agent's visitor
   * page lives at `/a/<handle>`, the only page of it the caller can open. Null otherwise.
   */
  sharedAgentHandle?: string | null;
  status: ChannelStatus;
  /**
   * Server-computed: a direct conversation where the caller may @mention an Agent that is not in it,
   * which then answers without joining (`ChannelMemberStatus` `temporary`). Absent on older payloads.
   */
  takesTemporaryAgents?: boolean;
  /**
   * The newest @mention of the caller in each Thread from the last 30 days, read or not; set by
   * the Channel list. The read position cannot tell whether one was seen, so the client's
   * per-Thread reads decide.
   */
  threadMentions?: ChannelThreadMention[];
  title: string;
  /**
   * Messages after `lastReadSequence` that are news to the caller: the main conversation, Threads
   * they follow, started, or wrote in, and any message that @mentions them. Replies in other
   * Threads are left out. Set by the Channel list.
   */
  unreadCount?: number;
  /** Bumped by every new message, so it orders conversations by latest activity. */
  updatedAt?: Date;
  /** Ignored for a direct conversation, which is always private. */
  visibility: ChannelVisibility;
  workspaceId: string | null;
}

export interface ChannelPublicMessage {
  /** An Agent's card asking its owner (the reader) to let someone use it, with its status. */
  agentAccess?: ChannelAgentAccessCard | null;
  agentId: string | null;
  /** An Agent's question with options, on an `ask` message; null otherwise. */
  ask?: ChannelAsk | null;
  author: {
    avatar: string | null;
    id: string | null;
    name: string | null;
    type: ChannelMemberActorType;
  };
  /** A person or an Agent shared as a contact card; the content holds its text fallback. */
  card?: ContactCard | null;
  /** An Agent asking the reader to connect a connector it needs; see {@link ChannelConnectorRequest}. */
  connector?: ChannelConnectorRequest | null;
  content: string;
  createdAt: Date;
  /** The calls and work an Agent put to its requester, on a `decision` message; null otherwise. */
  decision?: ChannelDecision | null;
  /**
   * Set once the message was deleted. Its row stays as a tombstone, without text, mentions or
   * attachments, so Threads, replies and jobs that point at it still resolve.
   */
  deletedAt?: Date | null;
  /**
   * A member's request, through this Agent, to run commands on a device the reader manages, with
   * its current status.
   */
  deviceExecRequest?: ChannelDeviceExecRequestCard | null;
  /** An Agent's request card for the reader's private device, with the grant's current status. */
  deviceGrant?: ChannelDeviceGrantCard | null;
  /** Set once the author has edited the text; shown as "(edited)". */
  editedAt?: Date | null;
  /**
   * What the author wrote in the composer, to render instead of `content` as Markdown; null when
   * the message has none (an Agent's, or one sent by a client that does not send it).
   */
  editorData?: ChannelMessageEditorData | null;
  fileIds: string[];
  id: string;
  /** What the message is; its payload, if any, is in the field named after it. */
  kind?: ChannelMessageKind;
  mentions: string[];
  /** The visitor a shared Agent posted this for, in a Channel they are not in; null otherwise. */
  postedFor?: ChannelMessagePostedFor | null;
  /**
   * Another Channel's reply this request brings back to the relaying Agent, or on an Agent's
   * report, the conversation between Agents it reports from; null otherwise.
   */
  receipt?: ChannelPublicMessageReceipt | null;
  recipientMemberIds: string[];
  /** Set while this Agent message is the card of a failed reply; null otherwise. */
  replyError?: ChannelReplyErrorRef | null;
  /** Bounded public quote, including when its original is outside the loaded page. */
  replyTo?: Pick<
    ChannelPublicMessage,
    'id' | 'author' | 'content' | 'deletedAt' | 'sequence' | 'threadId'
  > | null;
  replyToId: string | null;
  routingStatus: ChannelMessageRoutingStatus;
  sequence: number;
  /** The Agent topic behind a reply, only when the viewer ran it (owns that topic). */
  sourceTopicId?: string | null;
  sourceTopicTitle?: string | null;
  /** Cards the Agent drew in this reply (A2UI), in the order it drew them. Empty on requests. */
  surfaces?: ChannelMessageSurface[];
  /** With `surfaces`: how much of `content` is the reply's own text; the rest is their text form. */
  surfacesBodyLength?: number;
  threadId: string | null;
  userId: string | null;
  /** The Agent that relayed this request (or answered it, on a receipt); null otherwise. */
  via?: (ChannelMessageVia & { avatar: string | null }) | null;
  /**
   * A voice message's recording details (`metadata.voice`); the audio is its one file and
   * `content` the transcript. Null for any other message and once the message is deleted.
   */
  voice?: ChannelMessageVoice | null;
  /**
   * Works a reply's run touched, as the conversation's work summaries. Every member gets the
   * external ones, without the ids that link them to the requester's Work, topic and run. A shared
   * Agent's visitor also gets the internal Works of their own runs (collections, files, ...), with
   * the Agent owner's identity and spend removed. Empty on requests.
   */
  works?: WorkSummaryItem[];
}

export interface ChannelPublicJob {
  blockedCode: ChannelJobBlockCode | null;
  /** Server-computed for the current member: its requester or an admin. */
  canStop: boolean;
  /**
   * The device the reply runs on, waits for or failed to reach, when known: the claimed
   * device, a failed dispatch's route, or the Agent's own bound device.
   */
  deviceId?: string | null;
  /** Failure diagnostic only. */
  errorMessage: string | null;
  /** Category of a failure (a `ChatErrorType`), for a localized explanation. */
  errorType?: string | null;
  id: string;
  memberId: string;
  messageId: string;
  /** The acknowledgement the reply posted before its run, so its outcome can show under it. */
  openingMessageId?: string | null;
  publicationRevoked: boolean;
  /**
   * The request a reply still at work answers, as a bounded quote: who asked and what. Only on
   * queued and running replies; null when that message is gone, absent from older servers.
   */
  request?: Pick<
    ChannelPublicMessage,
    'id' | 'author' | 'content' | 'deletedAt' | 'sequence' | 'threadId'
  > | null;
  status: ChannelJobStatus;
  threadId: string | null;
  /**
   * The Agent topic the reply runs in, present only for the viewer who owns it (as
   * `sourceTopicId` on replies), so they can follow a reply still at work.
   */
  topicId?: string;
  /** That topic's title, under the same rule as `topicId`; null while the topic is unnamed. */
  topicTitle?: string | null;
  /** Git branch of the worktree the run works in, instead of the member's own directory. */
  worktreeBranch?: string | null;
  writerHeld: boolean;
}

/** A pending reply in the fields its status is derived from. */
export type ChannelReplyJob = Pick<
  ChannelPublicJob,
  'blockedCode' | 'id' | 'memberId' | 'publicationRevoked' | 'status' | 'threadId' | 'writerHeld'
>;

export interface ChannelPublicThread {
  /**
   * The person who opened the Thread; an external member of the Channel may archive only the
   * Threads they opened. Null for Threads opened before this was recorded; absent in views cached
   * before that.
   */
  createdByUserId?: string | null;
  followerMemberIds: string[];
  id: string;
  /**
   * When the newest reply worth reporting as unread was posted: an Agent's acknowledgement before
   * its run is not, so it does not mark the thread unread while its preview still shows. Null when
   * the thread holds only acknowledgements; present under the same conditions as `lastReply`.
   */
  lastNewsAt?: Date | null;
  /**
   * The newest reply, for threads whose root is on the loaded main-timeline page. Absent in
   * thread views and in views cached before summaries existed.
   */
  lastReply?: Pick<ChannelPublicMessage, 'author' | 'content' | 'createdAt' | 'id'> | null;
  /** Replies in the thread, under the same conditions as `lastReply`. */
  replyCount?: number;
  rootMessageId: string;
  rootSequence: number;
  status: ChannelThreadStatus;
  /** Name an Agent gave the Thread when it moved its reply there; otherwise the root names it. */
  title?: string;
}

export interface ChannelDetail {
  attachments: Array<{ fileType: string; id: string; name: string; size: number; url: string }>;
  channel: ChannelListItem;
  hasMore: boolean;
  /**
   * The view's jobs. A main-timeline view also carries its threads' jobs still at work (queued,
   * running, or holding the writer); filter by `threadId` for one conversation's own.
   */
  jobs: ChannelPublicJob[];
  /** False while the caller reads an open project Channel without being a member; sending joins. */
  joined?: boolean;
  members: ChannelPublicMember[];
  messages: ChannelPublicMessage[];
  /**
   * Pinned messages on the Channel's main timeline, ordered by original message sequence ascending.
   * Present on main-timeline views; omitted in Thread views and older servers.
   */
  pinnedMessages?: ChannelPinnedMessage[];
  /**
   * True while a shared Agent's owner reads a visitor's conversation with it: the same view, with
   * no composer and no message actions.
   */
  readOnly?: boolean;
  rootMessage: ChannelPublicMessage | null;
  /**
   * The person who owns the shared Agent of a `sharedAgent` conversation: the contact card a
   * refused reply offers the visitor. Null or absent otherwise.
   */
  sharedAgentOwner?: ContactUserProfile | null;
  threads: ChannelPublicThread[];
}

/**
 * A visitor's direct conversation with a shared Agent, as its owner lists them when the share
 * lets the owner read visitor conversations.
 */
export interface ShareVisitorConversation {
  createdAt: Date;
  /** The visitor's Channel. */
  id: string;
  lastMessage: ChannelLastMessage | null;
  /** USD cost of every run in the conversation, from its run topics. */
  totalCost: number;
  totalTokens: number;
  updatedAt: Date;
  visitor: ShareVisitorIdentity;
}

/** A share visitor as the shared Agent's owner sees them. */
export interface ShareVisitorIdentity {
  avatar: string | null;
  id: string;
  name: string | null;
}

/**
 * One run topic of a visitor's conversation with a shared Agent. A visitor's conversation spans
 * several: a new one starts after a long pause or when the Agent's configuration changes.
 */
export interface ShareVisitorTopic {
  createdAt: Date;
  id: string;
  /**
   * The start of the visitor's first message. Run topics get no generated title, so this is what
   * names one when `title` is empty.
   */
  preview: string | null;
  title: string | null;
  /** USD cost of the topic's runs. */
  totalCost: number;
  totalTokens: number;
  updatedAt: Date;
}

/** A visitor's run topic with its transcript, read-only for the shared Agent's owner. */
export interface ShareVisitorTopicDetail {
  /** Visitor turns carry the visitor as their sender. */
  messages: UIChatMessage[];
  topic: ShareVisitorTopic & { agentId: string; visitor: ShareVisitorIdentity };
}

/** A visitor's run topics with a shared Agent, newest first, for its owner's sidebar. */
export interface ShareVisitorTopicGroup {
  topics: ShareVisitorTopic[];
  visitor: ShareVisitorIdentity;
}

/** One attachment of a favorited message as it was when saved. The file itself may be gone since. */
export interface ChannelMessageFavoriteAttachment {
  fileType: string;
  /** Picture height in pixels as uploaded; null when unknown. */
  height: number | null;
  id: string;
  name: string;
  size: number;
  thumbhash: string | null;
  width: number | null;
}

/**
 * What a favorited Channel message looked like when it was saved
 * (`channel_message_favorites.snapshot`): enough to render it without reading the Channel, which
 * the person may have left and which, like the message, may be deleted since.
 */
export interface ChannelMessageFavoriteSnapshot {
  attachments: ChannelMessageFavoriteAttachment[];
  /** The author as the Channel named them then (its nickname chain), with their avatar. */
  author: {
    avatar: string | null;
    id: string | null;
    name: string | null;
    type: 'agent' | 'user';
  };
  /**
   * The Channel then. A direct conversation's `title` is whatever its opener stored, so name one
   * by `agentId` (with an Agent) or `peerUserId` (the other person, relative to whoever saved it).
   */
  channel: { agentId: string | null; id: string; peerUserId: string | null; title: string };
  content: string;
  /** When the message was sent, ISO 8601. */
  createdAt: string;
  kind: ChannelMessageKind;
  /**
   * The message's metadata (cards, surfaces, voice, ...) as `channel.detail` returned it to
   * readers then; read it the way that message's `metadata` is read.
   */
  metadata: Record<string, unknown>;
  sequence: number;
  threadId: string | null;
}
