import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';

import { projectChannelHistory } from '@lobechat/prompts/channel';
import type {
  ChannelCliPosted,
  ChannelCliPostParams,
  ChannelRequestDecisionsParams,
} from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';
import type { Command } from 'commander';

import { getChannelApi } from '../api/channel';
import {
  getChannelUserApi,
  listOwnChannels,
  listOwnThreads,
  readOwnHistory,
} from '../api/channelUser';
import { outputJson } from '../utils/format';
import { defaultRequestKey } from '../utils/requestKey';
import { parseCardFile } from './card';
import { hasOperationToken, inChannelRun } from './goal/reads';

const collectOption = (value: string, previous: string[]) => [...previous, value];

const readPostCards = async (files: string[]): Promise<unknown[]> => {
  if (files.filter((file) => file === '-').length > 1)
    throw new Error('Only one --card can read from stdin (-)');
  const cards: unknown[] = [];
  for (const file of files) {
    let text: string;
    try {
      text =
        file === '-'
          ? (await buffer(process.stdin)).toString('utf8')
          : await readFile(file, 'utf8');
    } catch (error) {
      throw new Error(`Cannot read ${file}: ${(error as Error).message}`, { cause: error });
    }
    cards.push(parseCardFile(text));
  }
  return cards;
};

const numberOption = (value: string) => {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new Error('Expected a non-negative integer');
  return result;
};

const NO_RUN_THREAD =
  'Opening a Thread needs a running Agent conversation: run it from the Agent run that answers in that Channel';

const NO_RUN_GATHER_THREAD =
  'Moving messages into a Thread needs a running Agent conversation: run it from the Agent run that answers in that Channel';

const NO_RUN_RENAME_THREAD =
  'No running Agent conversation to rename a Thread in: pass <threadId> and --channel <channelId> (from `lh channel list`) to rename a Thread as yourself';

const NO_RUN_DECIDE =
  'Putting decisions needs a running Agent: run it from the Agent run that asks';

const NO_RUN_CHANNEL =
  'No running Agent conversation to read: pass --channel <channelId> (from `lh channel list`) to read a Channel as yourself';

const STATUS_NEEDS_LOGIN =
  '--status is not available in an Agent run: each Thread in the list shows its own status';

const ONE_CONVERSATION = 'Pass either --channel or --exchange, not both';

/** A Thread the run's own Channel does not have: it may well be in another Channel. */
const threadNotInChannel = (threadId: string) =>
  `Thread ${threadId} is not in this Channel. To read a Thread of another Channel you and your requester are both in, pass --channel <channelId> (from \`lh channel list\`) with --thread`;

const isNotFound = (error: unknown) =>
  error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND';

/** The server refused the run a login named: not that person's running Channel run. */
const isRefusedRun = (error: unknown) =>
  error instanceof TRPCClientError && ['FORBIDDEN', 'CONFLICT'].includes(error.data?.code);

/**
 * Two credentials, never mixed:
 * - Inside a Channel run, its operation token, or the requester's own login naming the run by
 *   `LOBEHUB_OPERATION_ID` (Lobot or LobeHub desktop running the run's commands): reads stay in the
 *   run's Channel (its own conversation, or another Thread of it by `--thread`), a conversation
 *   with another Agent (`--exchange`), or, with the run token, another group Channel both the run's
 *   Agent and its requester are in (`--channel`); an Agent it asks is asked as the run's Agent. A
 *   Task run has no conversation of its own, so it always names one.
 * - The caller's own login (device login, a user `LOBEHUB_JWT`): `--channel` names any Channel the
 *   caller is a member of, checked like the app checks it, and Threads can be archived.
 * An operation-token run never falls back to the device owner's account.
 */
export const registerChannelCommand = (program: Command) => {
  const channel = program
    .command('channel')
    .description('List Channels, post as an Agent, read conversations and manage Threads');
  channel
    .command('history')
    .description('Read recent public messages; page backwards with the returned cursor')
    .option('--before <sequence>', 'Exclusive nextBeforeSequence cursor', numberOption)
    .option('--limit <count>', 'Messages per page (1–20, default 10)', numberOption)
    .option(
      '--thread <threadId>',
      'Read another Thread of this Channel (from `channel thread list`), or of --exchange, live',
    )
    .option(
      '--exchange <channelId>',
      'Read, within this run, your conversation with another Agent (the `exchange` of your report)',
    )
    .option(
      '--channel <channelId>',
      'Read another Channel (from `channel list`): in an Agent run, one you and your requester are both in; with your own login, any of yours',
    )
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        before?: number;
        channel?: string;
        exchange?: string;
        limit?: number;
        thread?: string;
      }) => {
        if (options.channel && options.exchange) throw new Error(ONE_CONVERSATION);
        // A run token is refused on the member routes, so its reads of another Channel go through
        // the run's own route, which checks the run's Agent and requester are both members.
        if (options.channel && !hasOperationToken()) {
          outputJson(
            await readOwnHistory(await getChannelUserApi(), {
              before: options.before,
              channelId: options.channel,
              limit: options.limit,
              threadId: options.thread,
            }),
          );
          return;
        }
        if (!inChannelRun()) throw new Error(NO_RUN_CHANNEL);
        const channel = await getChannelApi();
        const channelId = options.channel ?? options.exchange;
        const page = await channel.readMessages
          .query({
            beforeSequence: options.before,
            channelId,
            limit: options.limit,
            threadId: options.thread,
          })
          .catch((error: unknown) => {
            if (options.thread && !channelId && isNotFound(error))
              throw new Error(threadNotInChannel(options.thread), { cause: error });
            throw error;
          });
        outputJson(projectChannelHistory(page));
      },
    );
  channel
    .command('message <id>')
    .description('Read a full public message and its attachment links')
    .option('--offset <characters>', 'Continue at nextOffset', numberOption)
    .option('--thread <threadId>', 'The Thread `history --thread` returned the message from')
    .option('--exchange <channelId>', 'The conversation `history --exchange` returned it from')
    .option('--channel <channelId>', 'The Channel `history --channel` returned it from, in a run')
    .option('--json', 'Print structured JSON')
    .action(
      async (
        messageId: string,
        options: { channel?: string; exchange?: string; offset?: number; thread?: string },
      ) => {
        if (options.channel && options.exchange) throw new Error(ONE_CONVERSATION);
        const channel = await getChannelApi();
        outputJson(
          projectChannelHistory(
            await channel.readMessage.query({
              channelId: options.channel ?? options.exchange,
              messageId,
              offset: options.offset,
              threadId: options.thread,
            }),
          ),
        );
      },
    );
  channel
    .command('react <messageId> <emoji>')
    .description(
      'React to a message in this conversation with an emoji, as the running Agent; it posts nothing and notifies nobody',
    )
    .option('--remove', 'Remove your reaction instead')
    .option('--thread <threadId>', 'The Thread `history --thread` returned the message from')
    .option('--json', 'Print structured JSON')
    .action(
      async (messageId: string, emoji: string, options: { remove?: boolean; thread?: string }) => {
        const channel = await getChannelApi();
        outputJson(
          await channel.react.mutate({
            emoji,
            messageId,
            remove: options.remove,
            threadId: options.thread,
          }),
        );
      },
    );
  const configureListThreads = (cmd: Command) =>
    cmd
      .description('List the Threads of this Channel, newest first, to read one with --thread')
      .option('--active', 'Only Threads where you have a queued or running reply')
      .option('--before <threadId>', 'Exclusive cursor: nextBefore of the previous page')
      .option('--limit <count>', 'Threads per page (1–20, default 10)', numberOption)
      .option(
        '--channel <channelId>',
        'List the Threads of this Channel (from `channel list`): in an Agent run, one you and your requester are both in; with your own login, any of yours',
      )
      .option(
        '--status <status>',
        'With --channel and your own login: only `active` or `archived` Threads',
        (value) => {
          if (value !== 'active' && value !== 'archived')
            throw new Error('Expected `active` or `archived`');
          return value as 'active' | 'archived';
        },
      )
      .option('--json', 'Print structured JSON')
      .action(
        async (options: {
          active?: boolean;
          before?: string;
          channel?: string;
          limit?: number;
          status?: 'active' | 'archived';
        }) => {
          // As for `history`: a run token reads another Channel through the run's own route.
          if (options.channel && !hasOperationToken()) {
            outputJson(
              await listOwnThreads(await getChannelUserApi(), {
                channelId: options.channel,
                status: options.status,
              }),
            );
            return;
          }
          if (!inChannelRun()) throw new Error(NO_RUN_CHANNEL);
          if (options.status) throw new Error(STATUS_NEEDS_LOGIN);
          const channel = await getChannelApi();
          outputJson(
            await channel.listThreads.query({
              activeOnly: options.active,
              before: options.before,
              channelId: options.channel,
              limit: options.limit,
            }),
          );
        },
      );

  const configureCreateThread = (cmd: Command) =>
    cmd
      .description(
        'Open a new Thread in this Channel for one piece of work: the title is posted as its root, the request as its first message, and the Agent (you by default) answers there in a run of its own',
      )
      .requiredOption(
        '--title <title>',
        'Short title of the work, in the requester’s language (at most 200 characters)',
      )
      .requiredOption(
        '-c, --content <text>',
        'The request, self-contained: the run in the Thread sees the Thread and the Channel up to its root, not your conversation',
      )
      .option('--agent <agentId>', 'An Agent member of this Channel to answer; defaults to you')
      .option(
        '--request-key <key>',
        'Defaults to one derived from this run and what you send, so repeating the same command in a run opens the Thread once',
      )
      .option('--json', 'Print structured JSON')
      .action(
        async (options: {
          agent?: string;
          content: string;
          requestKey?: string;
          title: string;
        }) => {
          if (!inChannelRun()) throw new Error(NO_RUN_THREAD);
          const channel = await getChannelApi();
          outputJson(
            await channel.startThread.mutate({
              agentId: options.agent,
              content: options.content,
              requestKey:
                options.requestKey ??
                defaultRequestKey('channel.create-thread', {
                  agentId: options.agent,
                  content: options.content,
                  title: options.title,
                }),
              title: options.title,
            }),
          );
        },
      );

  const configureArchiveThread = (cmd: Command, archived: boolean) =>
    cmd
      .description(
        archived
          ? 'Archive a Thread as yourself, like archiving it in the app'
          : 'Bring an archived Thread back, as yourself',
      )
      .requiredOption('--channel <channelId>', 'The Channel the Thread belongs to')
      .option('--json', 'Print structured JSON')
      .action(async (threadId: string, options: { channel: string }) => {
        const api = await getChannelUserApi();
        const input = { channelId: options.channel, threadId };
        await (archived ? api.archiveThread.mutate(input) : api.unarchiveThread.mutate(input));
        outputJson({ archived, channelId: options.channel, threadId });
      });

  channel
    .command('list')
    .description(
      'List the Channels you belong to and their Agents, including from an ordinary Topic',
    )
    .option('--agent <agentId>', 'Only Channels this Agent is a member of')
    .option('--query <text>', 'Match the Channel title or an Agent name')
    .option('--limit <count>', 'Channels to return (1–20, default 10)', numberOption)
    .option('--json', 'Print structured JSON')
    .action(async (options: { agent?: string; limit?: number; query?: string }) => {
      const own = async () =>
        listOwnChannels(await getChannelUserApi(), {
          agentId: options.agent,
          limit: options.limit,
          query: options.query,
        });
      if (!inChannelRun()) {
        outputJson(await own());
        return;
      }
      const channel = await getChannelApi();
      const query = { agentId: options.agent, limit: options.limit, query: options.query };
      outputJson(
        hasOperationToken()
          ? await channel.listChannels.query(query)
          : // Older servers may only support the login directory outside a Channel.
            await channel.listChannels.query(query).catch((error: unknown) => {
              if (isRefusedRun(error)) return own();
              throw error;
            }),
      );
    });

  const thread = channel.command('thread').description('Manage Threads in a Channel');
  configureListThreads(thread.command('list'));
  configureCreateThread(thread.command('create'));
  thread
    .command('gather [messageIds...]')
    .description(
      'Move messages of this Channel’s main timeline into a Thread under the earliest of them: by default your requester’s latest messages and your answers. The run goes on, and its answer is posted in that Thread',
    )
    .requiredOption(
      '-t, --title <title>',
      'Short title for the Thread, in the requester’s language (at most 100 characters)',
    )
    .option(
      '--requested',
      'The person asked for it; needed where Agents may not open Threads on their own',
    )
    .option('--json', 'Print structured JSON')
    .action(async (messageIds: string[], options: { requested?: boolean; title: string }) => {
      if (!inChannelRun()) throw new Error(NO_RUN_GATHER_THREAD);
      const channel = await getChannelApi();
      if (!channel.gatherThread)
        throw new Error('This server does not support moving messages into a Thread');
      outputJson(
        await channel.gatherThread.mutate({
          ...(messageIds.length > 0 && { messageIds }),
          ...(options.requested && { requested: true }),
          title: options.title,
        }),
      );
    });
  thread
    .command('rename [threadId]')
    .description(
      'Rename a Thread in the current Channel (omit threadId to rename the Thread you are answering in), or pass --channel <channelId> with a threadId as yourself',
    )
    .requiredOption(
      '-t, --title <title>',
      'New short title for the Thread (at most 100 characters)',
    )
    .option(
      '--channel <channelId>',
      'Rename a Thread of this Channel as yourself (requires threadId)',
    )
    .option('--json', 'Print structured JSON')
    .action(async (threadId: string | undefined, options: { channel?: string; title: string }) => {
      if (options.channel) {
        if (!threadId?.trim()) throw new Error('Passing --channel requires a <threadId>');
        const api = await getChannelUserApi();
        const { data } = await api.renameThread.mutate({
          channelId: options.channel,
          threadId,
          title: options.title,
        });
        outputJson({ channelId: options.channel, threadId: data.threadId, title: data.title });
        return;
      }
      if (!inChannelRun()) throw new Error(NO_RUN_RENAME_THREAD);
      const channel = await getChannelApi();
      if (!channel.setThreadTitle)
        throw new Error('This server does not support renaming Channel Threads');
      outputJson(
        await channel.setThreadTitle.mutate({
          threadId,
          title: options.title,
        }),
      );
    });
  configureArchiveThread(thread.command('archive <threadId>'), true);
  configureArchiveThread(thread.command('unarchive <threadId>'), false);

  // Backward-compatible hidden aliases for legacy flat Thread commands.
  configureListThreads(channel.command('threads', { hidden: true }));
  configureCreateThread(channel.command('create-thread', { hidden: true }));
  configureArchiveThread(channel.command('archive-thread <threadId>', { hidden: true }), true);
  configureArchiveThread(channel.command('unarchive-thread <threadId>', { hidden: true }), false);
  channel
    .command('post')
    .description(
      'Post as the running Agent, or your own --agent-id outside a run. From a Topic or terminal, specify --user or --channel. Private replies stay in direct Channel conversations with the Agent.',
    )
    .option(
      '-c, --content <text>',
      'The message, self-contained: people there do not see this conversation. Optional when posting cards',
    )
    .option(
      '--card <file>',
      'JSON file with the A2UI 1.0 messages of one card (renderUI operations); repeatable, - reads stdin',
      collectOption,
      [],
    )
    .option(
      '--surface-id <id>',
      'Run only. Carry specific card(s) already drawn in this run by surfaceId (each in its latest drawing, including one already posted); repeatable',
      collectOption,
      [],
    )
    .option(
      '--no-cards',
      'Run only. Do not automatically attach unposted cards drawn earlier in this run',
    )
    .option(
      '--thread <threadId>',
      'The Thread to post in (from `channel thread list`); omit for the main timeline',
    )
    .option(
      '--agent-id <agentId>',
      'Your sending Agent, required only outside a running conversation',
    )
    .option(
      '--channel <channelId>',
      'A Channel you and the Agent belong to. Omit only for --user or the current Channel',
    )
    .option(
      '--user <userId>',
      'Post in this person’s direct conversation with the Agent. Use a userId or `owner` for the Agent’s owner. Incompatible with --channel and --thread',
    )
    .option(
      '--progress',
      'Channel runs only. Post a short progress update where you are answering without ending the reply or waking anyone. Wait at least three minutes after the request or last update. Omit --channel, --thread and --user',
    )
    .option(
      '--needs-action',
      'With --progress: the person must act now (a login, an approval, a link to open), so they are notified',
    )
    .option(
      '--request-key <key>',
      'Reuse a key to retry without posting twice. Defaults to a key derived from the run and message, or a fresh key outside a run',
    )
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        agentId?: string;
        card?: string[];
        cards?: boolean;
        channel?: string;
        content?: string;
        needsAction?: boolean;
        progress?: boolean;
        requestKey?: string;
        surfaceId?: string[];
        thread?: string;
        user?: string;
      }) => {
        const cardFiles = options.card ?? [];
        const surfaceIds = (options.surfaceId ?? []).map((id) => id.trim()).filter(Boolean);
        const noCards = options.cards === false;
        const content = options.content;
        const hasContent = !!content?.trim();

        if (options.needsAction && !options.progress)
          throw new Error('--needs-action goes with --progress');
        if (options.progress && (options.channel || options.thread || options.user))
          throw new Error(
            'A progress update goes where you are answering: drop --channel, --thread and --user',
          );
        if (options.user && (options.channel || options.thread))
          throw new Error(
            'Give either --user, or --channel/--thread: a person is reached in their direct conversation with you',
          );
        if (noCards && surfaceIds.length > 0)
          throw new Error('Cannot combine --no-cards with --surface-id');
        const running = inChannelRun();
        if (running && options.agentId)
          throw new Error('A running conversation already has a sending Agent. Omit --agent-id.');
        if (!running && options.progress)
          throw new Error('--progress requires a running Channel conversation');
        if (!running && surfaceIds.length > 0)
          throw new Error('--surface-id requires a running Agent conversation');
        if (!running && noCards)
          throw new Error('--no-cards requires a running Agent conversation');
        if (!running && !options.channel && !options.user)
          throw new Error('Outside a running Agent conversation, specify --user or --channel');
        if (!running && !hasContent && cardFiles.length === 0)
          throw new Error('Specify -c/--content or --card <file>');
        if (
          running &&
          !hasContent &&
          cardFiles.length === 0 &&
          surfaceIds.length === 0 &&
          (noCards || options.progress)
        )
          throw new Error('Specify -c/--content, --card <file>, or --surface-id <id>');

        const cards = cardFiles.length > 0 ? await readPostCards(cardFiles) : [];
        const input = {
          ...(cards.length > 0 && { cards }),
          channelId: options.channel,
          ...(content !== undefined && { content }),
          ...(noCards && { includeCards: false }),
          ...(options.progress && {
            progress: options.needsAction ? ('action' as const) : ('update' as const),
          }),
          ...(surfaceIds.length > 0 && { surfaceIds }),
          threadId: options.thread,
          userId: options.user,
        };
        const requestKey = options.requestKey ?? defaultRequestKey('channel.post', input);
        if (!running) {
          const agentId = options.agentId?.trim();
          if (!agentId)
            throw new Error('Outside a run, specify your sending Agent with --agent-id');
          const api = await getChannelUserApi();
          outputJson(
            await api.postAsAgent.mutate({
              agentId,
              ...(cards.length > 0 && { cards }),
              channelId: options.channel,
              ...(content !== undefined && { content }),
              requestKey,
              threadId: options.thread,
              userId: options.user,
            }),
          );
          return;
        }
        const channel = await getChannelApi();
        const postMessage = channel.postMessage.mutate as (
          payload: ChannelCliPostParams & { requestKey: string },
        ) => Promise<ChannelCliPosted>;
        outputJson(await postMessage({ ...input, requestKey }));
      },
    );
  channel
    .command('decide')
    .description(
      'Put a round of calls and work, or a report with what waits for them, to your requester as one card: `decide` items become decisions in their inbox, `execute` items become Tasks started in a Thread under the card. Each answer comes back to you as a reply to the card, or goes to the Thread an item names as its `source`. In a scheduled Task the card goes where the Task posts its results, or to your direct conversation with its owner',
    )
    .requiredOption(
      '-f, --file <path>',
      'JSON file `{ "title"?, "report"?, "items": [...] }` (up to 10 items, at least 1 without a report, as the builtin requestDecisions takes them); - reads stdin',
    )
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and the items, so repeating the same command in a run posts once',
    )
    .option('--json', 'Print structured JSON')
    .action(async (options: { file: string; requestKey?: string }) => {
      if (!inChannelRun()) throw new Error(NO_RUN_DECIDE);
      let input: ChannelRequestDecisionsParams;
      try {
        const raw =
          options.file === '-'
            ? (await buffer(process.stdin)).toString('utf8')
            : await readFile(options.file, 'utf8');
        input = JSON.parse(raw);
      } catch (error) {
        throw new Error(`Cannot read the decisions file: ${(error as Error).message}`, {
          cause: error,
        });
      }
      const channel = await getChannelApi();
      // A server that predates the procedure answers with procedureNotSupportedMessage.
      outputJson(
        await channel.requestDecisions!.mutate({
          ...input,
          requestKey: options.requestKey ?? defaultRequestKey('channel.decide', input),
        }),
      );
    });
  channel
    .command('send <channelId>')
    .description(
      'Ask one Agent, in the conversation between you two; its answer wakes you there. channelId only hints where the person reaches it',
    )
    .requiredOption('--agent <agentId>', 'Agent to ask')
    .requiredOption('-c, --content <text>', 'The message, self-contained')
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and what you send, so repeating the same command in a run posts once',
    )
    .option('--json', 'Print structured JSON')
    .action(
      async (
        channelId: string,
        options: { agent: string; content: string; requestKey?: string },
      ) => {
        const channel = await getChannelApi();
        outputJson(
          await channel.sendMessage.mutate({
            agentIds: [options.agent],
            channelId,
            content: options.content,
            requestKey:
              options.requestKey ??
              defaultRequestKey('channel.send', {
                agentId: options.agent,
                channelId,
                content: options.content,
              }),
          }),
        );
      },
    );
};
