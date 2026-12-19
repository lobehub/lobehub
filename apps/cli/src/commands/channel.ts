import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';

import { projectChannelHistory } from '@lobechat/prompts/channel';
import type { ChannelRequestDecisionsParams } from '@lobechat/types';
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
import { hasOperationToken, inChannelRun } from './goal/reads';

const numberOption = (value: string) => {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new Error('Expected a non-negative integer');
  return result;
};

const NO_RUN_THREAD =
  'Opening a Thread needs a running Agent conversation: run it from the Agent run that answers in that Channel';

const NO_RUN_POST =
  'Posting needs a running Agent conversation: run it from an Agent run that answers in a Channel';

const NO_RUN_RENAME_THREAD =
  'No running Agent conversation to rename a Thread in: pass <threadId> and --channel <channelId> (from `lh channel list`) to rename a Thread as yourself';

const NO_RUN_CHANNEL =
  'No running Agent conversation to read: pass --channel <channelId> (from `lh channel list`) to read a Channel as yourself';

/** The server refused the run a login named: not that person's running Channel run. */
const isRefusedRun = (error: unknown) =>
  error instanceof TRPCClientError && ['FORBIDDEN', 'CONFLICT'].includes(error.data?.code);

/**
 * Two credentials, never mixed:
 * - Inside a Channel run, its operation token, or the requester's own login naming the run by
 *   `LOBEHUB_OPERATION_ID` (Lobot or LobeHub desktop running the run's commands): reads stay in the
 *   run's Channel (its own conversation, or another Thread of it by `--thread`), and an Agent it
 *   asks is asked as the run's Agent.
 * - The caller's own login (device login, a user `LOBEHUB_JWT`): `--channel` names any Channel the
 *   caller is a member of, checked like the app checks it, and Threads can be archived.
 * An operation-token run never falls back to the device owner's account.
 */
export const registerChannelCommand = (program: Command) => {
  const channel = program
    .command('channel')
    .description(
      'Read the current Agent run’s Channel conversation and ask Agents in other Channels; with your own login, read, rename and archive Threads of your Channels',
    );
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
    .option('--channel <channelId>', 'Read this Channel as yourself, with your own login')
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        before?: number;
        channel?: string;
        exchange?: string;
        limit?: number;
        thread?: string;
      }) => {
        if (options.channel) {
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
        outputJson(
          projectChannelHistory(
            await channel.readMessages.query({
              beforeSequence: options.before,
              channelId: options.exchange,
              limit: options.limit,
              threadId: options.thread,
            }),
          ),
        );
      },
    );
  channel
    .command('message <id>')
    .description('Read a full public message and its attachment links')
    .option('--offset <characters>', 'Continue at nextOffset', numberOption)
    .option('--thread <threadId>', 'The Thread `history --thread` returned the message from')
    .option('--exchange <channelId>', 'The conversation `history --exchange` returned it from')
    .option('--json', 'Print structured JSON')
    .action(
      async (
        messageId: string,
        options: { exchange?: string; offset?: number; thread?: string },
      ) => {
        const channel = await getChannelApi();
        outputJson(
          projectChannelHistory(
            await channel.readMessage.query({
              channelId: options.exchange,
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
      .option('--channel <channelId>', 'List every Thread of this Channel as yourself')
      .option(
        '--status <status>',
        'With --channel: only `active` or `archived` Threads',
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
          if (options.channel) {
            outputJson(
              await listOwnThreads(await getChannelUserApi(), {
                channelId: options.channel,
                status: options.status,
              }),
            );
            return;
          }
          if (!inChannelRun()) throw new Error(NO_RUN_CHANNEL);
          const channel = await getChannelApi();
          outputJson(
            await channel.listThreads.query({
              activeOnly: options.active,
              before: options.before,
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
      'List the Channels your requester (or, with your own login, you) belong to and the Agents in each',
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
          : // A login inside a run that is not a Channel run (an ordinary chat) lists your own.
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
      'Post a message as yourself where you are not answering: an existing Thread, the main timeline, another Channel you are a member of, or a person directly with --user; an Agent you @mention by name answers there. With --progress, post a short progress update where you are answering instead',
    )
    .requiredOption(
      '-c, --content <text>',
      'The message, self-contained: people there do not see this conversation',
    )
    .option(
      '--thread <threadId>',
      'The Thread to post in (from `channel thread list`); omit for the main timeline',
    )
    .option('--channel <channelId>', 'Another Channel (from `channel list`); omit for this one')
    .option(
      '--user <userId>',
      'Post to this person (a userId from `channel list` people, or `owner` for the person who made you) in their direct conversation with you; their reply comes to you there. Not with --channel or --thread',
    )
    .option(
      '--progress',
      'A short progress update (one or two lines) where you are answering, at most every three to five minutes of long work, with a finding, result or risk rather than the current step: it wakes no one and answers nothing. Not with --channel, --thread or --user',
    )
    .option(
      '--needs-action',
      'With --progress: the person must act now (a login, an approval, a link to open), so they are notified',
    )
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and what you send, so repeating the same command in a run posts once',
    )
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        channel?: string;
        content: string;
        needsAction?: boolean;
        progress?: boolean;
        requestKey?: string;
        thread?: string;
        user?: string;
      }) => {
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
        if (!inChannelRun()) throw new Error(NO_RUN_POST);
        const channel = await getChannelApi();
        const input = {
          channelId: options.channel,
          content: options.content,
          ...(options.progress && {
            progress: options.needsAction ? ('action' as const) : ('update' as const),
          }),
          threadId: options.thread,
          userId: options.user,
        };
        outputJson(
          await channel.postMessage.mutate({
            ...input,
            requestKey: options.requestKey ?? defaultRequestKey('channel.post', input),
          }),
        );
      },
    );
  channel
    .command('decide')
    .description(
      'Put a round of calls and work to your requester as one card: `decide` items become decisions in their inbox, `execute` items become Tasks started in a Thread under the card. Each answer comes back to you as a reply to the card',
    )
    .requiredOption(
      '-f, --file <path>',
      'JSON file `{ "title"?, "items": [...] }` (1 to 10 items, as the builtin requestDecisions takes them); - reads stdin',
    )
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and the items, so repeating the same command in a run posts once',
    )
    .option('--json', 'Print structured JSON')
    .action(async (options: { file: string; requestKey?: string }) => {
      if (!inChannelRun()) throw new Error(NO_RUN_POST);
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
