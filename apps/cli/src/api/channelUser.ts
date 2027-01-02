import type {
  ChannelCliPosted,
  ChannelCliPostParams,
  ChannelDetail,
  ChannelListItem,
  ChannelRenamedThread,
  ChannelThreadStatus,
} from '@lobechat/types';

import { type AnyProcedure, wrapChannelApi } from './channel';
import { getTrpcClient } from './client';

interface Query<Input, Output> {
  query: (input: Input) => Promise<Output>;
}

interface Mutation<Input, Output> {
  mutate: (input: Input) => Promise<Output>;
}

/**
 * The ordinary, member-authorised `channel.*` procedures the app itself uses. They take the
 * caller's own login (device login, `LOBEHUB_JWT` user token) and check Channel membership like
 * the app does; a run's operation token is refused there, so a run keeps its own scoped twins.
 */
export interface ChannelUserApi {
  archiveThread: Mutation<{ channelId: string; threadId: string }, { success: boolean }>;
  detail: Query<
    { before?: number; channelId: string; limit?: number; threadId?: string },
    { data: ChannelDetail }
  >;
  list: Query<void, { data: ChannelListItem[] }>;
  postAsAgent: Mutation<
    Omit<ChannelCliPostParams, 'includeCards' | 'progress' | 'surfaceIds'> & {
      agentId: string;
      requestKey: string;
    },
    ChannelCliPosted
  >;
  renameThread: Mutation<
    { channelId: string; threadId: string; title: string },
    { data: ChannelRenamedThread; success: boolean }
  >;
  unarchiveThread: Mutation<{ channelId: string; threadId: string }, { success: boolean }>;
}

export const getChannelUserApi = async (): Promise<ChannelUserApi> => {
  const client = await getTrpcClient();
  return wrapChannelApi<ChannelUserApi>(
    (client as unknown as { channel: Record<string, AnyProcedure> }).channel,
  );
};

const EXCERPT_LENGTH = 280;

const excerpt = (text: string | null | undefined) => {
  if (!text) return '';
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text;
};

/** The caller's Channels, newest activity first, optionally narrowed like the run's `list`. */
export const listOwnChannels = async (
  api: ChannelUserApi,
  options: { agentId?: string; limit?: number; query?: string },
) => {
  const { data } = await api.list.query();
  const query = options.query?.trim().toLowerCase();
  const matched = data.filter(
    (channel) =>
      (!options.agentId ||
        channel.agentId === options.agentId ||
        channel.agentIds?.includes(options.agentId)) &&
      (!query || channel.displayTitle.toLowerCase().includes(query)),
  );
  const limit = options.limit ?? 20;
  return {
    channels: matched.slice(0, limit).map((channel) => ({
      agentIds: channel.agentIds ?? (channel.agentId ? [channel.agentId] : []),
      id: channel.id,
      lastMessageAt: channel.lastMessage?.createdAt ?? null,
      title: channel.displayTitle,
    })),
    hasMore: matched.length > limit,
  };
};

type PublicMessage = ChannelDetail['messages'][number];
type Attachment = ChannelDetail['attachments'][number];

/**
 * A message as the caller reads it. Its files carry the name and signed URL the view already
 * resolved: a member cannot open another member's personal files by id, so the ids alone would
 * leave a file-only message unreadable.
 */
const projectMessage = (message: PublicMessage, attachments: Map<string, Attachment>) => ({
  attachments: message.fileIds.map((id) => {
    const file = attachments.get(id);
    return file
      ? { fileType: file.fileType, id, name: file.name, size: file.size, url: file.url }
      : { id };
  }),
  author: { name: message.author.name, type: message.author.type },
  content: message.deletedAt ? '' : message.content,
  createdAt: message.createdAt,
  deleted: !!message.deletedAt,
  id: message.id,
});

/**
 * One page of a Channel's main timeline, or of one of its Threads, read as the caller. A Thread's
 * opening message lives on the main timeline, so its page carries it as `rootMessage`: a Thread
 * without replies still shows what it is about.
 */
export const readOwnHistory = async (
  api: ChannelUserApi,
  options: { before?: number; channelId: string; limit?: number; threadId?: string },
) => {
  const { data } = await api.detail.query({
    before: options.before,
    channelId: options.channelId,
    limit: options.limit ?? 10,
    threadId: options.threadId,
  });
  const messages = [...data.messages].sort((a, b) => a.sequence - b.sequence);
  const attachments = new Map(data.attachments.map((file) => [file.id, file]));
  const project = (message: PublicMessage) => projectMessage(message, attachments);
  return {
    channel: { id: data.channel.id, title: data.channel.displayTitle },
    messages: messages.map(project),
    nextBeforeSequence: data.hasMore && messages.length > 0 ? messages[0].sequence : null,
    ...(options.threadId
      ? { rootMessage: data.rootMessage ? project(data.rootMessage) : null }
      : {}),
    threadId: options.threadId ?? null,
  };
};

/** Concurrent Thread reads when filling in Threads the main page does not summarise. */
const THREAD_READ_CONCURRENCY = 5;
/** Replies read per Thread to fill its summary; more than this reports `replyCount: null`. */
const THREAD_REPLY_PAGE = 100;

interface ThreadFacts {
  lastReply: { author: string | null; content: string; createdAt: Date | string } | null;
  replyCount: number | null;
  root: string;
}

const mapLimit = async <T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) => {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/**
 * Every Thread of a Channel, newest first, read as the caller: what each is about, whether it is
 * archived and its latest reply, so a person or a scheduled run can decide what to archive.
 *
 * The Channel view lists every Thread but summarises only those whose root is on the main
 * timeline page it loaded; each older Thread is read on its own, so no Thread is reported
 * without its root and latest reply.
 */
export const listOwnThreads = async (
  api: ChannelUserApi,
  options: { channelId: string; status?: ChannelThreadStatus },
) => {
  const { data } = await api.detail.query({ channelId: options.channelId, limit: 100 });
  const roots = new Map(data.messages.map((message) => [message.id, message]));
  const threads = [...data.threads]
    .reverse()
    .filter((thread) => !options.status || thread.status === options.status);

  const facts = await mapLimit(threads, THREAD_READ_CONCURRENCY, async (thread) => {
    const root = roots.get(thread.rootMessageId);
    if (root && thread.lastReply !== undefined)
      return {
        lastReply: thread.lastReply
          ? {
              author: thread.lastReply.author.name,
              content: excerpt(thread.lastReply.content),
              createdAt: thread.lastReply.createdAt,
            }
          : null,
        replyCount: thread.replyCount ?? null,
        root: excerpt(root.content),
      } satisfies ThreadFacts;

    const { data: view } = await api.detail.query({
      channelId: options.channelId,
      limit: THREAD_REPLY_PAGE,
      threadId: thread.id,
    });
    const replies = view.messages.filter((message) => message.id !== thread.rootMessageId);
    const last = replies.reduce<(typeof replies)[number] | undefined>(
      (newest, message) => (!newest || message.sequence > newest.sequence ? message : newest),
      undefined,
    );
    return {
      lastReply: last
        ? {
            author: last.author.name,
            content: excerpt(last.deletedAt ? '' : last.content),
            createdAt: last.createdAt,
          }
        : null,
      replyCount: view.hasMore ? null : replies.length,
      root: excerpt(view.rootMessage?.content),
    } satisfies ThreadFacts;
  });

  return {
    channel: { id: data.channel.id, title: data.channel.displayTitle },
    threads: threads.map((thread, index) => ({
      ...facts[index],
      status: thread.status,
      threadId: thread.id,
      title: thread.title ?? null,
    })),
  };
};
