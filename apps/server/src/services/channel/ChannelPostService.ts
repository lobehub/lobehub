import type {
  ChannelMessagePostedFor,
  ChannelMessageSurface,
  ChannelPostedMessage,
  ChannelPostMessageParams,
} from '@lobechat/types';
import { CHANNEL_LIMITS } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import {
  ChannelError,
  ChannelExecutionRepository,
  ChannelHistoryRepository,
  ChannelRepository,
} from '@/database/repositories/channel';
import { findSharedChannelAgent } from '@/database/repositories/channel/agent';
import { requirePeerRelation } from '@/database/repositories/channel/peer';
import type { ChannelRunRequester } from '@/database/repositories/channel/runRequester';
import { findChannelRunRequester } from '@/database/repositories/channel/runRequester';
import { agents, channels as channelsTable, channelThreads } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { agentUsableByWhere } from '@/database/utils/agent-access';
import { notTrashed } from '@/database/utils/softDelete';

import { channelUrl } from './channelUrl';
import { channelContacts } from './contacts';
import { assertChannelEnabled } from './featureGate';
import { notifyChannelMentions } from './mention';
import { notifyChannel } from './notify';
import { wakeChannel } from './queue';
import { runSurfaces, unpostedRunSurfaces } from './runSurfaces';

/**
 * Lets a Channel run post as its own Agent somewhere other than where it is answering
 * (`lobe-channel.postMessage`): the main timeline or a Thread of its Channel, or of another
 * Channel the requester and the Agent are active members of. Agents may speak where they were not
 * called; the target Channel's own guards still apply (Agent active and unmuted, Channel not
 * archived, requester a member). The post carries the cards the run drew and answers no request.
 * Its `@Name` text mentions members there like a reply's does: people are notified, and a
 * mentioned Agent is woken to answer there for the same requester, within the reply ping-pong
 * limit counted from the request this run answers. The run itself (live, unrevoked, requester
 * still a member) is checked first, exactly as a history read checks it.
 *
 * With `userId` it posts to a person instead: in that person's direct conversation with the Agent,
 * opened for them when there is none, so their reply comes to the Agent there and runs as their
 * own request. Only someone the requester could message one-on-one (`requirePeerRelation`) and
 * who can use the Agent themselves (as their own or their workspace's, or through its live share)
 * is reached, or, when the requester is the Agent's owner, anyone else they could message: that
 * person's replies then wait for the owner's approval (`awaitingApproval`, an access request filed
 * at the claim), so the owner's Agent never runs for them unasked. Another person's Agent is never
 * handed to a third person this way. The post names the requester it was sent for
 * (`metadata.postedFor`).
 *
 * Another person's shared Agent runs for a visitor as its owner, so the Channels it reaches are
 * the owner's: it posts only where it is itself an active member, never to a person by `userId`
 * (the conversation would be opened in its owner's name), and a post outside the visitor's
 * conversation names the visitor it was sent for, linking back when they asked in a public
 * Channel.
 */
type Run = Awaited<ReturnType<ChannelHistoryRepository['currentRun']>>;

export class ChannelPostService {
  private readonly history: ChannelHistoryRepository;
  private readonly channels: ChannelRepository;

  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly operationId: string,
    private readonly workspaceId?: string,
  ) {
    this.history = new ChannelHistoryRepository(db, userId, workspaceId);
    this.channels = new ChannelRepository(db, userId, workspaceId, channelContacts);
  }

  /**
   * `requestId` (the tool call id) makes a retried call return the message it already posted.
   * Cards: those this run drew and has not posted yet (`lobe-a2ui.renderUI`), unless
   * `includeCards` is false; `surfaceIds` names the cards instead, a card already posted included
   * (its latest drawing). With cards the text may be empty. The result names the cards it carried,
   * so neither a later post nor the run's own answer carries them again.
   */
  postMessage = async (
    params: ChannelPostMessageParams,
    requestId: string,
  ): Promise<ChannelPostedMessage> => {
    await assertChannelEnabled(this.userId);
    const run = await this.history.currentRun(this.operationId, { allowShared: true });
    const personId = params.userId?.trim();
    if (personId) return this.postToPerson(run, personId, params, requestId);
    const channelId = params.channelId?.trim() || run.channelId;
    // Read before the Thread, so a Channel the requester is not in tells nothing about its Threads.
    const access = await this.channels.findAccess(channelId);
    if (!access) throw new ChannelError('NOT_FOUND', 'Channel not found, or you are not a member');
    const threadId = await this.openThread(channelId, params.threadId?.trim() || null);
    if (channelId === run.channelId && threadId === run.manifest.threadId)
      throw new ChannelError(
        'BAD_REQUEST',
        'That is where you are answering; your final answer is posted there',
      );
    const { content, surfaces } = await this.body(params);

    const postedFor = channelId === run.channelId ? undefined : await this.visitorPostedFor(run);

    const message = await this.channels.postAgentMessage(channelId, {
      agentId: run.manifest.self.agentId,
      content,
      metadata: {
        operationId: this.operationId,
        ...(postedFor && { postedFor }),
        source: 'agent-post',
      },
      requestKey: `agent-post:${this.operationId}:${requestId}`,
      ...(surfaces.length > 0 && { surfaces }),
      threadId,
    });
    await notifyChannel(this.db, channelId);
    // A visitor of a shared Agent is not a member of the owner's other Channels: nobody there
    // can be woken on their behalf, so the post stays text.
    const requesterMemberId =
      channelId === run.channelId
        ? run.manifest.requesterMemberId
        : postedFor
          ? undefined
          : access.member.id;
    if (requesterMemberId)
      await this.deliverMentions(run, channelId, message.id, requesterMemberId);

    return {
      cards: surfaces.length,
      channelId,
      channelTitle: access.channel.title,
      messageId: message.id,
      surfaceIds: [...new Set(surfaces.map((surface) => surface.surfaceId))],
      threadId: message.threadId,
      url: await channelUrl(
        this.db,
        { userId: this.userId, workspaceId: this.workspaceId },
        channelId,
        access.channel.projectId,
      ),
    };
  };

  /** `@Name` in the post: people are notified and mentioned Agents woken there. */
  private deliverMentions = async (
    run: { channelId: string; manifest: { requestMessageId: string } },
    channelId: string,
    messageId: string,
    requesterMemberId: string,
  ) => {
    const executions = new ChannelExecutionRepository(this.db);
    const mentioned = await executions
      .requestMentionHops(run.channelId, run.manifest.requestMessageId)
      .then((hops) =>
        executions.deliverPostMentions(channelId, messageId, { hops: hops + 1, requesterMemberId }),
      )
      .catch((error) => {
        console.error('[channel:post-mentions]', error);
        return undefined;
      });
    if (!mentioned?.mentions.length) return;
    notifyChannelMentions(
      this.db,
      {
        // The Agent wrote it, so the person it ran for is notified like anyone else.
        includeActor: true,
        userId: this.userId,
        workspaceId: mentioned.workspaceId ?? undefined,
      },
      { channelId, id: messageId, mentions: mentioned.mentions },
    );
    if (mentioned.woke) await wakeChannel(channelId);
  };

  /**
   * The post in `personId`'s direct conversation with this run's Agent; see the class comment for
   * who is reached. The checks run before the conversation is opened, so a refused post leaves
   * nothing behind.
   */
  private postToPerson = async (
    run: Run,
    personId: string,
    params: ChannelPostMessageParams,
    requestId: string,
  ): Promise<ChannelPostedMessage> => {
    if (params.channelId?.trim() || params.threadId?.trim())
      throw new ChannelError(
        'BAD_REQUEST',
        'Give either userId, or channelId and threadId; a person is reached in their direct conversation with you',
      );
    const requester = await findChannelRunRequester(
      this.db,
      run.channelId,
      run.manifest.requesterMemberId,
    );
    if (!requester) throw new ChannelError('FORBIDDEN', 'Only a person’s request reaches a person');
    if (requester.userId !== this.userId)
      throw new ChannelError(
        'FORBIDDEN',
        'Answering through your owner’s share, you can post only in Channels you are a member of',
      );
    const { content, surfaces } = await this.body(params);

    const agentId = run.manifest.self.agentId;
    if (personId !== requester.userId) {
      try {
        await this.db.transaction((tx) =>
          requirePeerRelation(
            tx,
            channelContacts,
            this.workspaceId ?? null,
            requester.userId,
            personId,
          ),
        );
      } catch (error) {
        if (!(error instanceof ChannelError)) throw error;
        throw new ChannelError(
          'NOT_FOUND',
          `${requester.name} cannot message that person here; reach them in a Channel you share with them`,
        );
      }
    }
    // Someone who cannot use the Agent is still reached when its owner asked: their reply waits
    // for the owner's approval (the claim files an access request), so nothing runs on the owner's
    // account without it. Anyone else's Agent is never handed to a third person this way.
    const usable = personId === requester.userId || (await this.usableBy(agentId, personId));
    if (!usable && (await this.agentOwnerId(agentId)) !== requester.userId)
      throw new ChannelError(
        'FORBIDDEN',
        `That person cannot use you, and only your owner can reach them anyway. Tell ${requester.name}; your owner can share you or make you visible in the workspace`,
      );

    const person = new ChannelRepository(this.db, personId, this.workspaceId, channelContacts);
    const existing = await person.findDirectAccess(agentId);
    if (existing?.channel.isDeleted)
      throw new ChannelError(
        'CONFLICT',
        'That person moved their conversation with you to the trash; reach them in a Channel you share instead',
      );
    // `sharedAgent` admits an Agent the person reaches through its share; one they can use as
    // their own opens as usual. The repository checks that again under its lock.
    const access =
      existing ??
      (await person.create({
        agentConfig: {},
        agentId,
        ...(usable ? { sharedAgent: true } : { openedByOwnerId: requester.userId }),
        title: run.manifest.self.name.slice(0, CHANNEL_LIMITS.titleLength),
      }));
    const channelId = access.channel.id;
    if (channelId === run.channelId && !run.manifest.threadId)
      throw new ChannelError(
        'BAD_REQUEST',
        'That is where you are answering; your final answer is posted there',
      );
    const self = personId === requester.userId;
    const postedFor = self ? undefined : await this.postedFor(run, requester);
    const message = await person.postAgentMessage(channelId, {
      agentId,
      content,
      metadata: {
        operationId: this.operationId,
        ...(postedFor && { postedFor }),
        source: 'agent-post',
      },
      requestKey: `agent-post:${this.operationId}:${requestId}`,
      ...(surfaces.length > 0 && { surfaces }),
      threadId: null,
    });
    await notifyChannel(this.db, channelId);
    const name = self
      ? requester.name
      : ((await findChannelRunRequester(this.db, channelId, access.member.id))?.name ?? '');

    return {
      ...(!usable && { awaitingApproval: true }),
      cards: surfaces.length,
      channelId,
      channelTitle: access.channel.title,
      messageId: message.id,
      person: name,
      surfaceIds: [...new Set(surfaces.map((surface) => surface.surfaceId))],
      threadId: null,
      // Only its person opens the conversation; the requester gets a link to their own.
      ...(self && {
        url: await channelUrl(
          this.db,
          { userId: this.userId, workspaceId: this.workspaceId },
          channelId,
          access.channel.projectId,
        ),
      }),
    };
  };

  /** The post's text and cards, checked before anything is written. */
  private body = async (params: ChannelPostMessageParams) => {
    const content = params.content?.trim() ?? '';
    if (content.length > CHANNEL_LIMITS.contentLength)
      throw new ChannelError('BAD_REQUEST', 'The message is too long');
    const surfaces = params.includeCards === false ? [] : await this.runCards(params.surfaceIds);
    if (!content && !surfaces.length)
      throw new ChannelError(
        'BAD_REQUEST',
        'Give content, or draw a card with lobe-a2ui renderUI in this run first (cards you already posted are not posted again unless you name them in surfaceIds)',
      );
    return { content, surfaces };
  };

  /**
   * Whether a person can run this Agent themselves, so a reply in their direct conversation with
   * it runs: as their own or their workspace's, or through a live share that admits them.
   */
  private usableBy = async (agentId: string, userId: string) => {
    const [usable] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(agentUsableByWhere(agentId, { userId, workspaceId: this.workspaceId }))
      .limit(1);
    return !!usable || !!(await findSharedChannelAgent(this.db, userId, agentId));
  };

  /** The Agent's owner, unless it is trashed or gone. */
  private agentOwnerId = async (agentId: string) => {
    const [agent] = await this.db
      .select({ ownerId: agents.userId })
      .from(agents)
      .where(and(eq(agents.id, agentId), notTrashed(agents.isDeleted)))
      .limit(1);
    return agent?.ownerId ?? undefined;
  };

  /**
   * Who a shared Agent's post is for, when the run answers a visitor rather than the Agent's owner
   * (the execution identity); undefined for the owner's own runs.
   */
  private visitorPostedFor = async (run: Run): Promise<ChannelMessagePostedFor | undefined> => {
    const requester = await findChannelRunRequester(
      this.db,
      run.channelId,
      run.manifest.requesterMemberId,
    );
    if (!requester || requester.userId === this.userId) return undefined;
    return this.postedFor(run, requester);
  };

  /**
   * The requester a post names, with a link back to where they asked when that Channel is public,
   * which the post's readers can open.
   */
  private postedFor = async (
    run: Run,
    requester: ChannelRunRequester,
  ): Promise<ChannelMessagePostedFor> => {
    const [source] = await this.db
      .select({
        projectId: channelsTable.projectId,
        title: channelsTable.title,
        visibility: channelsTable.visibility,
        workspaceId: channelsTable.workspaceId,
      })
      .from(channelsTable)
      .where(eq(channelsTable.id, run.channelId))
      .limit(1);
    if (source?.visibility !== 'public') return requester;
    return {
      ...requester,
      source: {
        channelId: run.channelId,
        title: source.title ?? '',
        url: await channelUrl(
          this.db,
          { userId: requester.userId, workspaceId: source.workspaceId ?? undefined },
          run.channelId,
          source.projectId,
        ),
      },
    };
  };

  /**
   * The Thread a post goes to, checked before the post: one that is gone is refused, and an
   * archived one too, since the post would otherwise land on the main timeline, possibly where
   * this run is answering.
   */
  private openThread = async (channelId: string, threadId: string | null) => {
    if (!threadId) return null;
    const [thread] = await this.db
      .select({ status: channelThreads.status })
      .from(channelThreads)
      .where(
        and(
          eq(channelThreads.channelId, channelId),
          eq(channelThreads.id, threadId),
          notTrashed(channelThreads.isDeleted),
        ),
      )
      .limit(1);
    if (!thread) throw new ChannelError('NOT_FOUND', 'Thread not found in that Channel');
    if (thread.status === 'archived')
      throw new ChannelError(
        'CONFLICT',
        'That Thread is archived; post on the main timeline or another Thread',
      );
    return threadId;
  };

  /**
   * The cards this post carries, read from the run's Topic: the named ones (latest drawing of
   * each), or else every card the run drew and no earlier post of it carried.
   */
  private runCards = async (surfaceIds?: string[]): Promise<ChannelMessageSurface[]> => {
    const operation = await new AgentOperationModel(
      this.db,
      this.userId,
      this.workspaceId,
    ).findById(this.operationId);
    const named = surfaceIds?.map((id) => id.trim()).filter(Boolean);
    if (!operation?.topicId) {
      if (named?.length) throw new ChannelError('BAD_REQUEST', 'No card drawn in this run');
      return [];
    }
    const messages = new MessageModel(this.db, this.userId, this.workspaceId);
    if (!named?.length) return unpostedRunSurfaces(messages, this.operationId, operation.topicId);

    const latest = new Map(
      (await runSurfaces(messages, this.operationId, operation.topicId)).map((surface) => [
        surface.surfaceId,
        surface,
      ]),
    );
    const missing = named.filter((id) => !latest.has(id));
    if (missing.length)
      throw new ChannelError(
        'BAD_REQUEST',
        `No card ${missing.join(', ')} drawn in this run; draw it with lobe-a2ui renderUI first`,
      );
    return [...new Set(named)].map((id) => latest.get(id)!);
  };
}
