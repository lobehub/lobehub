import type {
  ChannelCreatedThread,
  ChannelCreateThreadParams,
  ChannelDirectoryPage,
  ChannelGatheredThread,
  ChannelGatherThreadParams,
  ChannelHistoryMessageDetail,
  ChannelHistoryPage,
  ChannelListChannelsParams,
  ChannelListThreadsParams,
  ChannelReadMessageParams,
  ChannelReadMessagesParams,
  ChannelRenamedThread,
  ChannelRenameThreadParams,
  ChannelSendMessageParams,
  ChannelSentMessage,
  ChannelThreadPage,
} from './channel';
import type {
  ChannelRequestDecisionsParams,
  ChannelRequestDecisionsResult,
} from './channelDecision';
import type {
  ChannelConnectorRequestResult,
  ChannelCredentialRequestResult,
  ChannelRequestConnectorParams,
  ChannelRequestCredentialParams,
} from './channelMessageCard';
import type { ChannelReacted, ChannelReactParams } from './channelReaction';

/** Result of drawing a card for the run's reply: what to fix, or the surface it replaced. */
export type ChannelCardRenderResult =
  | { errors: string[]; message: string; ok: false }
  | { message: string; ok: true; replaced: boolean; surfaceId: string };

interface Query<Input, Output> {
  query: (input: Input) => Promise<Output>;
}

interface Mutation<Input, Output> {
  mutate: (input: Input) => Promise<Output>;
}

/** Repeat a request key to retry without posting twice. */
interface WithRequestKey {
  requestKey: string;
}

/**
 * Text-only shape accepted by servers that predate card posting (`content` required, no card
 * fields). Kept in `ChannelCliApi.postMessage` so older overlay servers stay type-compatible.
 */
export interface ChannelCliLegacyPostParams {
  channelId?: string;
  content: string;
  progress?: 'action' | 'update';
  threadId?: string;
  userId?: string;
}

/** Text and/or A2UI cards an Agent posts as itself where it is not answering, or a progress update where it is. */
export interface ChannelCliPostParams {
  /** Inline A2UI 1.0 cards (each an operations array) to validate and attach to this post. */
  cards?: unknown[];
  /** Another Channel the Agent is a member of; omit for the Channel it is answering in. */
  channelId?: string;
  /** The post's own words; may be empty when it carries cards. */
  content?: string;
  /**
   * Carry unposted cards drawn earlier in this run (`lobe-a2ui.renderUI` / `lh card render`).
   * Defaults to true when neither `cards`, `surfaceIds` nor `progress` is given; false posts none.
   */
  includeCards?: boolean;
  /**
   * A progress update where the Agent is answering, posted while long work runs: `update` is a
   * status line, `action` asks the person to act now and notifies them. Not with `channelId`,
   * `threadId` or `userId`.
   */
  progress?: 'action' | 'update';
  /** Specific cards drawn in this run (by `surfaceId`) to carry, including ones already posted. */
  surfaceIds?: string[];
  /** A Thread of that Channel; omit for its main timeline. */
  threadId?: string;
  /**
   * A person (from `listChannels` people) to post to instead: the post lands in their direct
   * conversation with the Agent, opened for them when there is none. Not with `channelId`.
   */
  userId?: string;
}

export interface ChannelCliPosted {
  /**
   * With `userId`: the person cannot use the Agent yet, so their reply waits for its owner's
   * approval.
   */
  awaitingApproval?: boolean;
  /** How many A2UI cards went out with the post. */
  cards?: number;
  channelId: string;
  channelTitle: string;
  messageId: string;
  /** With `userId`: the person whose direct conversation it landed in. */
  person?: string;
  /** How to reference the post in a Channel reply (`<#chn_…>` or `<#cht_…>`). */
  reference?: string;
  /** The `surfaceId`s of the cards carried by the post. */
  surfaceIds?: string[];
  /** The Thread it is in; null on the main timeline. */
  threadId: string | null;
  /** Absent for a person's direct conversation, which only that person opens. */
  url?: string;
}

/**
 * The `channel.*` procedures the CLI's `channel`, `card`, `connector` and `cred` commands call. A server
 * without channels has none of them.
 */
export interface ChannelCliApi {
  cardGuide: Query<{ components?: string[] } | undefined, { guide: string }>;
  /**
   * Moves main-timeline messages into a Thread, the run's own exchange by default. Not
   * `gatherMessages`, the person's procedure that takes `channelId` directly. Absent on a server
   * that predates it.
   */
  gatherThread?: Mutation<ChannelGatherThreadParams, ChannelGatheredThread>;
  listChannels: Query<ChannelListChannelsParams, ChannelDirectoryPage>;
  listThreads: Query<ChannelListThreadsParams, ChannelThreadPage>;
  /**
   * Accepts both card-capable servers (`ChannelCliPostParams`) and older text-only servers
   * (`ChannelCliLegacyPostParams`); the CLI omits card fields unless passed.
   */
  postMessage:
    | Mutation<ChannelCliPostParams & WithRequestKey, ChannelCliPosted>
    | Mutation<ChannelCliLegacyPostParams & WithRequestKey, ChannelCliPosted>;
  react: Mutation<ChannelReactParams & { remove?: boolean }, ChannelReacted>;
  readMessage: Query<ChannelReadMessageParams, ChannelHistoryMessageDetail>;
  readMessages: Query<ChannelReadMessagesParams, ChannelHistoryPage>;
  renderCard: Mutation<{ operations: unknown }, ChannelCardRenderResult>;
  requestConnector: Mutation<
    ChannelRequestConnectorParams & WithRequestKey,
    ChannelConnectorRequestResult
  >;
  /** Absent on a server that predates it. */
  requestCredential?: Mutation<
    ChannelRequestCredentialParams & WithRequestKey,
    ChannelCredentialRequestResult
  >;
  /**
   * Posts a `decision` card putting calls (Briefs) and work (Tasks) to the run's requester.
   * Absent on a server that predates it.
   */
  requestDecisions?: Mutation<
    ChannelRequestDecisionsParams & WithRequestKey,
    ChannelRequestDecisionsResult
  >;
  /**
   * Posts a card asking the run's requester for a secret one of their devices types once. The
   * value never reaches the server or the Agent; the Agent later gets a handle. Absent on a server
   * without the device secret channel.
   */
  requestDeviceSecret?: Mutation<
    {
      deviceId: string;
      label: string;
      reason?: string;
      target: 'secure-field' | 'terminal';
      terminalId?: string;
    } & WithRequestKey,
    { expiresAt: number; messageId: string; requestId: string }
  >;
  sendMessage: Mutation<ChannelSendMessageParams & WithRequestKey, ChannelSentMessage>;
  /**
   * Renames a Thread in the run's Channel (the Thread the run is answering in when `threadId` is
   * omitted). Not `renameThread`, the person's procedure that takes `channelId` directly. Absent
   * on a server that predates it.
   */
  setThreadTitle?: Mutation<ChannelRenameThreadParams, ChannelRenamedThread>;
  /**
   * Opens a Thread with a request the Agent answers there in a run of its own. Not
   * `createThread`, the person's procedure that opens an empty Thread under a typed name.
   */
  startThread: Mutation<ChannelCreateThreadParams & WithRequestKey, ChannelCreatedThread>;
  /** Has the device type a secret it holds, by handle. Absent without the secret channel. */
  typeDeviceSecret?: Mutation<
    { deviceId: string; handle: string; terminalId?: string },
    { message: string; ok: boolean }
  >;
}
