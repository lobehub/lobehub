import type {
  ChannelArchivedThread,
  ChannelArchiveThreadParams,
  ChannelDirectoryPage,
  ChannelHistoryMessageDetail,
  ChannelHistoryPage,
  ChannelListChannelsParams,
  ChannelListThreadsParams,
  ChannelReadMessageParams,
  ChannelReadMessagesParams,
  ChannelSendMessageParams,
  ChannelSentMessage,
  ChannelThreadPage,
} from './channel';
import type {
  ChannelConnectorRequestResult,
  ChannelRequestConnectorParams,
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
 * The `channel.*` procedures the CLI's `channel`, `card` and `connector` commands call. A server
 * without channels has none of them.
 */
export interface ChannelCliApi {
  /**
   * Optional while servers that serve channels add it: the overlay type check runs this contract
   * against servers released before it. The CLI reports a server without it.
   */
  archiveOtherThread?: Mutation<ChannelArchiveThreadParams, ChannelArchivedThread>;
  cardGuide: Query<{ components?: string[] } | undefined, { guide: string }>;
  listChannels: Query<ChannelListChannelsParams, ChannelDirectoryPage>;
  listThreads: Query<ChannelListThreadsParams, ChannelThreadPage>;
  react: Mutation<ChannelReactParams & { remove?: boolean }, ChannelReacted>;
  readMessage: Query<ChannelReadMessageParams, ChannelHistoryMessageDetail>;
  readMessages: Query<ChannelReadMessagesParams, ChannelHistoryPage>;
  renderCard: Mutation<{ operations: unknown }, ChannelCardRenderResult>;
  requestConnector: Mutation<
    ChannelRequestConnectorParams & WithRequestKey,
    ChannelConnectorRequestResult
  >;
  sendMessage: Mutation<ChannelSendMessageParams & WithRequestKey, ChannelSentMessage>;
}
