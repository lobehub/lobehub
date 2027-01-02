import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { TRPCClientError } from '@trpc/client';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerChannelCommand } from './channel';

const historyMessage = {
  author: { id: 'agent-example', name: 'Coder', type: 'agent' },
  content: 'Working in /workspace/demo, issue #42.',
  contentLength: 37,
  fileIds: ['file-example'],
  id: 'message-example',
  sequence: 12,
  threadId: null,
  truncated: false,
};

const {
  archiveThread,
  postAsAgent,
  postMessage,
  requestDecisions,
  startThread,
  detail,
  hasOperationToken,
  list,
  listChannels,
  listThreads,
  readMessages,
  readMessage,
  gatherThread,
  react,
  renameThread,
  sendMessage,
  setThreadTitle,
  unarchiveThread,
  output,
} = vi.hoisted(() => ({
  archiveThread: vi.fn(),
  postAsAgent: vi.fn(),
  postMessage: vi.fn(),
  requestDecisions: vi.fn(),
  startThread: vi.fn(),
  detail: vi.fn(),
  hasOperationToken: vi.fn(),
  list: vi.fn(),
  listChannels: vi.fn(),
  listThreads: vi.fn(),
  readMessages: vi.fn(),
  readMessage: vi.fn(),
  gatherThread: vi.fn(),
  react: vi.fn(),
  renameThread: vi.fn(),
  sendMessage: vi.fn(),
  setThreadTitle: vi.fn(),
  unarchiveThread: vi.fn(),
  output: vi.fn(),
}));
vi.mock('./goal/reads', () => ({
  channelRunOperationId: () =>
    hasOperationToken() ? undefined : process.env.LOBEHUB_OPERATION_ID || undefined,
  hasOperationToken,
  inChannelRun: () => hasOperationToken() || !!process.env.LOBEHUB_OPERATION_ID,
}));
vi.mock('../api/client', () => ({
  getTrpcClient: async () => ({
    channel: {
      archiveThread: { mutate: archiveThread },
      postAsAgent: { mutate: postAsAgent },
      postMessage: { mutate: postMessage },
      requestDecisions: { mutate: requestDecisions },
      startThread: { mutate: startThread },
      detail: { query: detail },
      list: { query: list },
      unarchiveThread: { mutate: unarchiveThread },
      listChannels: { query: listChannels },
      listThreads: { query: listThreads },
      readMessages: { query: readMessages },
      readMessage: { query: readMessage },
      gatherThread: { mutate: gatherThread },
      react: { mutate: react },
      renameThread: { mutate: renameThread },
      sendMessage: { mutate: sendMessage },
      setThreadTitle: { mutate: setThreadTitle },
    },
  }),
}));
vi.mock('../utils/format', () => ({ outputJson: output }));

describe('Channel CLI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasOperationToken.mockReturnValue(true);
  });
  const run = (args: string[]) => {
    const program = new Command();
    registerChannelCommand(program);
    return program.parseAsync(args, { from: 'user' });
  };
  it('reacts as the running Agent, and takes a reaction back with --remove', async () => {
    react.mockResolvedValue({ added: true, emoji: '👀', messageId: 'message-example' });
    await run(['channel', 'react', 'message-example', '👀', '--json']);
    expect(react).toHaveBeenLastCalledWith({
      emoji: '👀',
      messageId: 'message-example',
      remove: undefined,
      threadId: undefined,
    });
    expect(output).toHaveBeenCalledWith({ added: true, emoji: '👀', messageId: 'message-example' });

    await run(['channel', 'react', 'message-example', '👀', '--remove', '--thread', 'thread-a']);
    expect(react).toHaveBeenLastCalledWith({
      emoji: '👀',
      messageId: 'message-example',
      remove: true,
      threadId: 'thread-a',
    });
  });

  it('prints the cursor and messages without supplying an arbitrary channel or user identity', async () => {
    const page = { cutoffSequence: 20, messages: [historyMessage], nextBeforeSequence: 12 };
    readMessages.mockResolvedValue(page);
    await run(['channel', 'history', '--before', '20', '--limit', '5', '--json']);
    expect(readMessages).toHaveBeenCalledWith({
      beforeSequence: 20,
      limit: 5,
      threadId: undefined,
    });
    expect(output).toHaveBeenCalledWith({
      messages: [
        {
          author: historyMessage.author,
          content: historyMessage.content,
          contentLength: historyMessage.contentLength,
          fileIds: historyMessage.fileIds,
          id: historyMessage.id,
          truncated: false,
        },
      ],
      nextBeforeSequence: 12,
    });
  });
  it('continues a long message', async () => {
    readMessage.mockResolvedValue({ message: historyMessage, nextOffset: null, offset: 12000 });
    await run(['channel', 'message', 'message-id', '--offset', '12000', '--json']);
    expect(readMessage).toHaveBeenCalledWith({
      messageId: 'message-id',
      offset: 12000,
      threadId: undefined,
    });
    const result = output.mock.calls[0][0];
    expect(result.message).not.toHaveProperty('sequence');
    expect(result.message).not.toHaveProperty('threadId');
    expect(result.message.content).toBe(historyMessage.content);
    expect(result.message.id).toBe(historyMessage.id);
    expect(result.nextOffset).toBeNull();
    expect(result.offset).toBe(12000);
  });
  it('lists the Threads of another Channel through the run’s own route', async () => {
    const threads = { nextBefore: null, threads: [] };
    listThreads.mockResolvedValue(threads);
    await run(['channel', 'thread', 'list', '--channel', 'chn_other', '--json']);
    expect(listThreads).toHaveBeenCalledWith({ channelId: 'chn_other' });
    expect(output).toHaveBeenCalledWith(threads);
    await expect(
      run(['channel', 'thread', 'list', '--channel', 'chn_other', '--status', 'active']),
    ).rejects.toThrow('--status');
  });
  it('lists the Channel Threads and reads one by its id', async () => {
    const threads = { nextBefore: null, threads: [] };
    listThreads.mockResolvedValue(threads);
    await run(['channel', 'thread', 'list', '--active', '--limit', '3', '--json']);
    expect(listThreads).toHaveBeenCalledWith({ activeOnly: true, before: undefined, limit: 3 });
    expect(output).toHaveBeenCalledWith(threads);

    readMessages.mockResolvedValue({ cutoffSequence: 9, messages: [], nextBeforeSequence: null });
    await run(['channel', 'history', '--thread', 'cht_example', '--json']);
    expect(readMessages).toHaveBeenCalledWith({
      beforeSequence: undefined,
      limit: undefined,
      threadId: 'cht_example',
    });

    readMessage.mockResolvedValue({ message: historyMessage, nextOffset: null, offset: 0 });
    await run(['channel', 'message', 'message-id', '--thread', 'cht_example', '--json']);
    expect(readMessage).toHaveBeenCalledWith({
      messageId: 'message-id',
      offset: undefined,
      threadId: 'cht_example',
    });
  });
  it('reads a conversation with another Agent by --exchange, within the run', async () => {
    readMessages.mockResolvedValue({ cutoffSequence: 9, messages: [], nextBeforeSequence: null });
    await run(['channel', 'history', '--exchange', 'chn_pair', '--json']);
    expect(readMessages).toHaveBeenCalledWith({
      beforeSequence: undefined,
      channelId: 'chn_pair',
      limit: undefined,
      threadId: undefined,
    });

    readMessage.mockResolvedValue({ message: historyMessage, nextOffset: null, offset: 0 });
    await run(['channel', 'message', 'message-id', '--exchange', 'chn_pair', '--json']);
    expect(readMessage).toHaveBeenCalledWith({
      channelId: 'chn_pair',
      messageId: 'message-id',
      offset: undefined,
      threadId: undefined,
    });
  });
  it('reads another Channel by --channel within the run, since its token is refused on member routes', async () => {
    readMessages.mockResolvedValue({ cutoffSequence: 9, messages: [], nextBeforeSequence: null });
    await run(['channel', 'history', '--channel', 'chn_console', '--thread', 'cht_dataset']);
    expect(readMessages).toHaveBeenCalledWith({
      beforeSequence: undefined,
      channelId: 'chn_console',
      limit: undefined,
      threadId: 'cht_dataset',
    });
    expect(detail).not.toHaveBeenCalled();

    readMessage.mockResolvedValue({ message: historyMessage, nextOffset: null, offset: 0 });
    await run(['channel', 'message', 'message-id', '--channel', 'chn_console']);
    expect(readMessage).toHaveBeenCalledWith({
      channelId: 'chn_console',
      messageId: 'message-id',
      offset: undefined,
      threadId: undefined,
    });

    await expect(
      run(['channel', 'history', '--channel', 'chn_console', '--exchange', 'chn_pair']),
    ).rejects.toThrow('Pass either --channel or --exchange, not both');
  });
  it('points a Thread the run’s Channel lacks at --channel, not at another workspace', async () => {
    readMessages.mockRejectedValue(
      TRPCClientError.from({
        error: {
          code: -32004,
          data: { code: 'NOT_FOUND', httpStatus: 404 },
          message: 'Thread not found',
        },
      }),
    );
    await expect(run(['channel', 'history', '--thread', 'cht_elsewhere'])).rejects.toThrow(
      'Thread cht_elsewhere is not in this Channel. To read a Thread of another Channel you and your requester are both in, pass --channel <channelId>',
    );
    // Not found in the Channel it named is the server's answer as it is.
    await expect(
      run(['channel', 'history', '--channel', 'chn_console', '--thread', 'cht_elsewhere']),
    ).rejects.toThrow('Thread not found');
  });
  it('surfaces denied reads without retrying under another credential', async () => {
    readMessages.mockRejectedValue(new Error('Operation has already ended'));
    await expect(run(['channel', 'history'])).rejects.toThrow('Operation has already ended');
    expect(readMessages).toHaveBeenCalledTimes(1);
    expect(output).not.toHaveBeenCalled();
  });
  it('lists where Agents can be reached', async () => {
    const page = { channels: [], hasMore: false };
    listChannels.mockResolvedValue(page);
    await run(['channel', 'list', '--agent', 'agent-1', '--query', 'general', '--limit', '3']);
    expect(listChannels).toHaveBeenCalledWith({ agentId: 'agent-1', limit: 3, query: 'general' });
    expect(output).toHaveBeenCalledWith(page);
  });
  it('asks one --agent with a retry key', async () => {
    sendMessage.mockResolvedValue({ messageId: 'message-sent' });
    await run([
      'channel',
      'send',
      'channel-1',
      '--agent',
      'agent-1',
      '-c',
      'Please take a look',
      '--request-key',
      'retry-1',
    ]);
    expect(sendMessage).toHaveBeenCalledWith({
      agentIds: ['agent-1'],
      channelId: 'channel-1',
      content: 'Please take a look',
      requestKey: 'retry-1',
    });
    await run(['channel', 'send', 'channel-1', '--agent', 'agent-1', '-c', 'Hi']);
    expect(sendMessage.mock.calls[1][0].requestKey).toMatch(/^[\da-f-]{36}$/);
  });

  it('opens a Thread for one piece of work, answered by the run’s Agent unless --agent names another', async () => {
    const created = { messageId: 'msg-1', threadId: 'cht-1', title: 'Coding plan regions' };
    startThread.mockResolvedValue(created);
    await run([
      'channel',
      'thread',
      'create',
      '--title',
      'Coding plan regions',
      '-c',
      'Show each device’s region on the coding plan pages',
      '--request-key',
      'retry-1',
    ]);
    expect(startThread).toHaveBeenCalledWith({
      agentId: undefined,
      content: 'Show each device’s region on the coding plan pages',
      requestKey: 'retry-1',
      title: 'Coding plan regions',
    });
    expect(output).toHaveBeenCalledWith(created);

    await run([
      'channel',
      'thread',
      'create',
      '--title',
      'Review',
      '-c',
      'Review it',
      '--agent',
      'agt-2',
    ]);
    expect(startThread.mock.calls[1][0]).toMatchObject({ agentId: 'agt-2' });
    expect(startThread.mock.calls[1][0].requestKey).toMatch(/^[\da-f-]{36}$/);
  });

  it('posts in an existing Thread, or on the main timeline without --thread', async () => {
    const posted = { channelId: 'chn-1', messageId: 'msg-1', threadId: 'cht-1' };
    postMessage.mockResolvedValue(posted);
    await run([
      'channel',
      'post',
      '--thread',
      'cht-1',
      '-c',
      '@Cook continue here',
      '--request-key',
      'retry-1',
    ]);
    expect(postMessage).toHaveBeenCalledWith({
      channelId: undefined,
      content: '@Cook continue here',
      requestKey: 'retry-1',
      threadId: 'cht-1',
    });
    expect(output).toHaveBeenCalledWith(posted);

    await run(['channel', 'post', '--channel', 'chn-2', '-c', 'Done']);
    expect(postMessage.mock.calls[1][0]).toMatchObject({
      channelId: 'chn-2',
      threadId: undefined,
    });
    expect(postMessage.mock.calls[1][0].requestKey).toMatch(/^[\da-f-]{36}$/);
  });

  it('puts a round of decisions from a JSON file as one card', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lh-decide-'));
    const file = path.join(dir, 'items.json');
    const items = {
      items: [
        { kind: 'decide', title: 'Merge #24765?' },
        { instruction: 'Close it with a note', kind: 'execute', title: 'Close #24744' },
      ],
      title: 'Patrol round',
    };
    await writeFile(file, JSON.stringify(items));
    const posted = { items: [], messageId: 'msg-1' };
    requestDecisions.mockResolvedValue(posted);

    await run(['channel', 'decide', '--file', file, '--request-key', 'retry-1']);
    expect(requestDecisions).toHaveBeenCalledWith({ ...items, requestKey: 'retry-1' });
    expect(output).toHaveBeenCalledWith(posted);

    await writeFile(file, '{ not json');
    await expect(run(['channel', 'decide', '--file', file])).rejects.toThrow(
      'Cannot read the decisions file',
    );
  });

  it('posts once when a run repeats the same post without --request-key', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-1');
    try {
      postMessage.mockResolvedValue({ channelId: 'chn-dm', messageId: 'msg-1', threadId: null });
      await run(['channel', 'post', '--user', 'user-tj', '-c', 'Sync']);
      await run(['channel', 'post', '--user', 'user-tj', '-c', 'Sync']);
      await run(['channel', 'post', '--user', 'user-arvin', '-c', 'Sync']);
      const [first, repeat, other] = postMessage.mock.calls.map(([input]) => input.requestKey);
      expect(repeat).toBe(first);
      expect(other).not.toBe(first);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('posts to a person directly with --user, never together with --channel or --thread', async () => {
    const posted = { channelId: 'chn-dm', messageId: 'msg-2', person: 'tj', threadId: null };
    postMessage.mockResolvedValue(posted);
    await run(['channel', 'post', '--user', 'user-tj', '-c', 'Arvin is looking for you']);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: undefined,
        content: 'Arvin is looking for you',
        threadId: undefined,
        userId: 'user-tj',
      }),
    );
    expect(output).toHaveBeenCalledWith(posted);

    postMessage.mockClear();
    await expect(
      run(['channel', 'post', '--user', 'user-tj', '--thread', 'cht-1', '-c', 'Hi']),
    ).rejects.toThrow('Give either --user');
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('reaches the Agent’s owner with --user owner, resolved by the server', async () => {
    postMessage.mockResolvedValue({ channelId: 'chn-owner', messageId: 'msg-3', threadId: null });
    await run(['channel', 'post', '--user', 'owner', '-c', 'Arvin asked me to tell you']);
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner' }));
  });

  it('never lets a run override its sender or fall back to a login on refusal', async () => {
    await expect(
      run(['channel', 'post', '--agent-id', 'other', '--user', 'u', '-c', 'Hi']),
    ).rejects.toThrow('Omit --agent-id');
    listChannels.mockRejectedValueOnce(new Error('forbidden'));
    await expect(run(['channel', 'list'])).rejects.toThrow('forbidden');
    expect(list).not.toHaveBeenCalled();
    expect(postAsAgent).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('posts a progress update where it is answering, and one that needs action', async () => {
    postMessage.mockResolvedValue({ channelId: 'chn-1', messageId: 'msg-3', threadId: 'cht-1' });
    await run(['channel', 'post', '--progress', '-c', '20/63 done']);
    expect(postMessage.mock.calls[0][0]).toMatchObject({
      channelId: undefined,
      content: '20/63 done',
      progress: 'update',
      threadId: undefined,
    });

    await run(['channel', 'post', '--progress', '--needs-action', '-c', 'Approve the npm login']);
    expect(postMessage.mock.calls[1][0]).toMatchObject({ progress: 'action' });

    postMessage.mockClear();
    await expect(
      run(['channel', 'post', '--progress', '--thread', 'cht-2', '-c', 'Hi']),
    ).rejects.toThrow('where you are answering');
    await expect(run(['channel', 'post', '--needs-action', '-c', 'Hi'])).rejects.toThrow(
      '--needs-action goes with --progress',
    );
    await expect(run(['channel', 'post', '--progress'])).rejects.toThrow(
      'Specify -c/--content, --card <file>, or --surface-id <id>',
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('posts inline A2UI cards from files or stdin, with or without text, and controls run cards', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lh-post-card-'));
    const cardA = [{ createSurface: { surfaceId: 'summary' }, version: '1.0' }];
    const cardB = [{ createSurface: { surfaceId: 'trend' }, version: '1.0' }];
    const fileA = path.join(dir, 'a.json');
    const fileB = path.join(dir, 'b.json');
    await writeFile(fileA, JSON.stringify(cardA));
    await writeFile(fileB, JSON.stringify({ operations: cardB }));
    postMessage.mockResolvedValue({
      cards: 2,
      channelId: 'chn-2',
      messageId: 'msg-card',
      surfaceIds: ['summary', 'trend'],
      threadId: null,
    });

    await run([
      'channel',
      'post',
      '--channel',
      'chn-2',
      '--card',
      fileA,
      '--card',
      fileB,
      '--request-key',
      'cards-1',
    ]);
    expect(postMessage).toHaveBeenLastCalledWith({
      cards: [cardA, cardB],
      channelId: 'chn-2',
      requestKey: 'cards-1',
      threadId: undefined,
      userId: undefined,
    });

    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: Readable.from([Buffer.from(JSON.stringify({ operations: cardA }))]),
    });
    try {
      await run(['channel', 'post', '--user', 'owner', '--card', '-', '-c', 'Daily']);
    } finally {
      Object.defineProperty(process, 'stdin', stdin);
    }
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cards: [cardA],
        content: 'Daily',
        userId: 'owner',
      }),
    );

    await run([
      'channel',
      'post',
      '--channel',
      'chn-2',
      '--surface-id',
      'weekly',
      '--surface-id',
      'trend',
    ]);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        channelId: 'chn-2',
        surfaceIds: ['weekly', 'trend'],
      }),
    );

    await run(['channel', 'post', '--channel', 'chn-2', '-c', 'Text only', '--no-cards']);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        channelId: 'chn-2',
        content: 'Text only',
        includeCards: false,
      }),
    );

    // Inside a run, omitting -c and --card lets the server post unposted cards drawn earlier.
    await run(['channel', 'post', '--channel', 'chn-2']);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        channelId: 'chn-2',
      }),
    );
    expect(postMessage.mock.calls.at(-1)![0]).not.toHaveProperty('content');

    postMessage.mockClear();
    await expect(
      run(['channel', 'post', '--channel', 'chn-2', '--card', '-', '--card', '-']),
    ).rejects.toThrow('Only one --card can read from stdin');
    await expect(
      run(['channel', 'post', '--channel', 'chn-2', '--no-cards', '--surface-id', 'weekly']),
    ).rejects.toThrow('Cannot combine --no-cards with --surface-id');
    await expect(run(['channel', 'post', '--channel', 'chn-2', '--no-cards'])).rejects.toThrow(
      'Specify -c/--content, --card <file>, or --surface-id <id>',
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  describe('with your own login inside a Channel run', () => {
    beforeEach(() => {
      hasOperationToken.mockReturnValue(false);
      vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-run');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('reads the run’s conversation, naming the run', async () => {
      readMessages.mockResolvedValue({ hasMore: false, messages: [] });
      await run(['channel', 'history', '--limit', '3']);
      expect(readMessages).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 3, operationId: 'op-run' }),
      );
    });

    it('posts as the run’s Agent, naming the run', async () => {
      postMessage.mockResolvedValue({ channelId: 'chn-1', messageId: 'msg-1', threadId: null });
      await run(['channel', 'post', '--progress', '-c', 'Half done']);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'op-run', progress: 'update' }),
      );
    });

    it('lists your own Channels when the run is not a Channel run', async () => {
      listChannels.mockRejectedValue(
        TRPCClientError.from({
          error: {
            code: -32003,
            data: { code: 'FORBIDDEN', httpStatus: 403 },
            message: 'No running Channel conversation of yours',
          },
        }),
      );
      list.mockResolvedValue({ data: [], success: true });
      await run(['channel', 'list']);
      expect(listChannels).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'op-run' }));
      expect(list).toHaveBeenCalled();
    });
  });

  describe('with your own login', () => {
    beforeEach(() => {
      hasOperationToken.mockReturnValue(false);
      vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('requires an explicit sender and destination, and keeps progress inside Channels', async () => {
      vi.stubEnv('LOBEHUB_AGENT_ID', 'stale');
      await expect(run(['channel', 'post', '--user', 'u', '-c', 'Hi'])).rejects.toThrow(
        '--agent-id',
      );
      await expect(
        run(['channel', 'post', '--agent-id', 'a', '--thread', 't', '-c', 'Hi']),
      ).rejects.toThrow('--channel');
      await expect(
        run(['channel', 'post', '--agent-id', 'a', '--progress', '-c', 'Hi']),
      ).rejects.toThrow('--progress');
      expect(postAsAgent).not.toHaveBeenCalled();
    });

    it('posts to a person or Thread with the explicit login-owned Agent', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'lh-post-login-card-'));
      const cardOps = [{ createSurface: { surfaceId: 'daily' }, version: '1.0' }];
      const cardFile = path.join(dir, 'daily.json');
      await writeFile(cardFile, JSON.stringify(cardOps));

      await run([
        'channel',
        'post',
        '--agent-id',
        'a',
        '--user',
        'u',
        '-c',
        'Hi',
        '--request-key',
        'one',
      ]);
      await run([
        'channel',
        'post',
        '--agent-id',
        'a',
        '--channel',
        'c',
        '--thread',
        't',
        '-c',
        'Hi',
      ]);
      await run([
        'channel',
        'post',
        '--agent-id',
        'a',
        '--channel',
        'c',
        '--card',
        cardFile,
        '--request-key',
        'card-only',
      ]);
      expect(postAsAgent.mock.calls[0][0]).toMatchObject({
        agentId: 'a',
        userId: 'u',
        requestKey: 'one',
      });
      expect(postAsAgent.mock.calls[1][0]).toMatchObject({
        agentId: 'a',
        channelId: 'c',
        threadId: 't',
      });
      expect(postAsAgent.mock.calls[2][0]).toMatchObject({
        agentId: 'a',
        cards: [cardOps],
        channelId: 'c',
        requestKey: 'card-only',
      });
      expect(postAsAgent.mock.calls[2][0]).not.toHaveProperty('content');

      await expect(run(['channel', 'post', '--agent-id', 'a', '--channel', 'c'])).rejects.toThrow(
        'Specify -c/--content or --card <file>',
      );
      await expect(
        run(['channel', 'post', '--agent-id', 'a', '--channel', 'c', '--surface-id', 'daily']),
      ).rejects.toThrow('--surface-id requires a running Agent conversation');
      await expect(
        run(['channel', 'post', '--agent-id', 'a', '--channel', 'c', '-c', 'Hi', '--no-cards']),
      ).rejects.toThrow('--no-cards requires a running Agent conversation');
      expect(postMessage).not.toHaveBeenCalled();
    });

    it('posts nothing without a destination outside an Agent run', async () => {
      await expect(run(['channel', 'post', '-c', 'Hi'])).rejects.toThrow(
        'running Agent conversation',
      );
      expect(postMessage).not.toHaveBeenCalled();
    });

    it('opens no Thread outside an Agent run', async () => {
      await expect(
        run(['channel', 'thread', 'create', '--title', 'Work', '-c', 'Do it']),
      ).rejects.toThrow('running Agent conversation');
      expect(startThread).not.toHaveBeenCalled();
    });

    const channelView = {
      attachments: [
        {
          fileType: 'image/png',
          id: 'file-shot',
          name: 'lock.png',
          size: 2048,
          url: 'https://files.example/lock.png',
        },
      ],
      channel: { displayTitle: 'General', id: 'chn_example00001' },
      hasMore: true,
      messages: [
        {
          author: { id: 'u1', name: 'Arvin', type: 'user' },
          content: 'Ship the lock icon fix',
          createdAt: '2026-12-01T00:00:00.000Z',
          fileIds: [],
          id: 'msg-root',
          sequence: 41,
        },
        {
          author: { id: 'a1', name: 'Justin', type: 'agent' },
          content: '',
          createdAt: '2026-12-01T00:01:00.000Z',
          deletedAt: null,
          fileIds: ['file-shot', 'file-unsigned'],
          id: 'msg-2',
          sequence: 42,
        },
      ],
      threads: [
        {
          id: 'cht_old000000001',
          lastReply: { author: { name: 'Justin' }, content: 'Merged', createdAt: 'x', id: 'r' },
          replyCount: 3,
          rootMessageId: 'msg-root',
          status: 'archived',
        },
        { id: 'cht_new000000001', rootMessageId: 'msg-gone', status: 'active', title: 'Lock' },
      ],
    };

    it('refuses to guess a Channel without --channel instead of calling the run-only route', async () => {
      await expect(run(['channel', 'history'])).rejects.toThrow('--channel <channelId>');
      await expect(run(['channel', 'thread', 'list'])).rejects.toThrow('--channel <channelId>');
      expect(readMessages).not.toHaveBeenCalled();
      expect(listThreads).not.toHaveBeenCalled();
    });

    it('lists your own Channels through the member-authorised route', async () => {
      list.mockResolvedValue({
        data: [
          {
            agentId: null,
            agentIds: ['agt-a'],
            displayTitle: 'Lobot',
            id: 'chn-1',
            lastMessage: null,
          },
          { agentId: 'agt-b', displayTitle: 'Other', id: 'chn-2', lastMessage: null },
        ],
      });
      await run(['channel', 'list', '--query', 'lob', '--json']);
      expect(listChannels).not.toHaveBeenCalled();
      expect(output).toHaveBeenCalledWith({
        channels: [{ agentIds: ['agt-a'], id: 'chn-1', lastMessageAt: null, title: 'Lobot' }],
        hasMore: false,
      });
    });

    it('reads a Channel page oldest first with a cursor', async () => {
      detail.mockResolvedValue({ data: channelView });
      await run(['channel', 'history', '--channel', 'chn_example00001', '--limit', '2']);
      expect(detail).toHaveBeenCalledWith({
        before: undefined,
        channelId: 'chn_example00001',
        limit: 2,
        threadId: undefined,
      });
      const page = output.mock.calls[0][0];
      expect(page.messages.map((m: { id: string }) => m.id)).toEqual(['msg-root', 'msg-2']);
      // A file-only message stays readable: its files carry name and URL, not just an id.
      expect(page.messages[1].attachments).toEqual([
        {
          fileType: 'image/png',
          id: 'file-shot',
          name: 'lock.png',
          size: 2048,
          url: 'https://files.example/lock.png',
        },
        { id: 'file-unsigned' },
      ]);
      expect(page.nextBeforeSequence).toBe(41);
      expect(page.channel).toEqual({ id: 'chn_example00001', title: 'General' });
      expect(page).not.toHaveProperty('rootMessage');
    });

    it('reads a Thread with its opening message, even before any reply', async () => {
      detail.mockResolvedValue({
        data: {
          ...channelView,
          hasMore: false,
          messages: [],
          rootMessage: channelView.messages[0],
          threads: [],
        },
      });
      await run(['channel', 'history', '--channel', 'chn_example00001', '--thread', 'cht_a']);
      expect(detail).toHaveBeenCalledWith({
        before: undefined,
        channelId: 'chn_example00001',
        limit: 10,
        threadId: 'cht_a',
      });
      const page = output.mock.calls[0][0];
      expect(page.messages).toEqual([]);
      expect(page.rootMessage).toEqual({
        author: { name: 'Arvin', type: 'user' },
        content: 'Ship the lock icon fix',
        createdAt: '2026-12-01T00:00:00.000Z',
        attachments: [],
        deleted: false,
        id: 'msg-root',
      });
      expect(page.threadId).toBe('cht_a');
    });

    it('lists every Thread newest first, reading Threads whose root is off the page', async () => {
      // `cht_new…` has its root beyond the main page: the view lists it without a summary.
      const olderThreadView = {
        channel: channelView.channel,
        hasMore: false,
        messages: [
          {
            author: { id: 'u1', name: 'Arvin', type: 'user' },
            content: 'Still on it',
            createdAt: '2026-12-02T00:00:00.000Z',
            deletedAt: null,
            fileIds: [],
            id: 'reply-1',
            sequence: 7,
          },
          {
            author: { id: 'a1', name: 'Justin', type: 'agent' },
            content: 'PR merged',
            createdAt: '2026-12-02T01:00:00.000Z',
            deletedAt: null,
            fileIds: [],
            id: 'reply-2',
            sequence: 9,
          },
        ],
        rootMessage: { content: 'Shrink the private lock icon', id: 'msg-gone' },
        threads: [],
      };
      detail.mockImplementation(async (input: { threadId?: string }) => ({
        data: input.threadId ? olderThreadView : channelView,
      }));
      await run(['channel', 'thread', 'list', '--channel', 'chn_example00001']);
      expect(detail).toHaveBeenCalledWith({ channelId: 'chn_example00001', limit: 100 });
      expect(detail).toHaveBeenCalledWith({
        channelId: 'chn_example00001',
        limit: 100,
        threadId: 'cht_new000000001',
      });
      // The summarised Thread needs no extra read.
      expect(detail).toHaveBeenCalledTimes(2);
      expect(output.mock.calls[0][0].threads).toEqual([
        {
          lastReply: {
            author: 'Justin',
            content: 'PR merged',
            createdAt: '2026-12-02T01:00:00.000Z',
          },
          replyCount: 2,
          root: 'Shrink the private lock icon',
          status: 'active',
          threadId: 'cht_new000000001',
          title: 'Lock',
        },
        {
          lastReply: { author: 'Justin', content: 'Merged', createdAt: 'x' },
          replyCount: 3,
          root: 'Ship the lock icon fix',
          status: 'archived',
          threadId: 'cht_old000000001',
          title: null,
        },
      ]);

      detail.mockClear();
      await run([
        'channel',
        'thread',
        'list',
        '--channel',
        'chn_example00001',
        '--status',
        'archived',
      ]);
      expect(output.mock.calls[1][0].threads.map((t: { threadId: string }) => t.threadId)).toEqual([
        'cht_old000000001',
      ]);
      expect(detail).toHaveBeenCalledTimes(1);
    });

    it('leaves replyCount unknown when a Thread has more replies than one read returns', async () => {
      detail.mockImplementation(async (input: { threadId?: string }) => ({
        data: input.threadId
          ? { ...channelView, hasMore: true, messages: [], rootMessage: null, threads: [] }
          : channelView,
      }));
      await run([
        'channel',
        'thread',
        'list',
        '--channel',
        'chn_example00001',
        '--status',
        'active',
      ]);
      expect(output.mock.calls[0][0].threads[0]).toMatchObject({
        lastReply: null,
        replyCount: null,
        root: '',
      });
    });

    it('archives and unarchives a Thread', async () => {
      archiveThread.mockResolvedValue({ success: true });
      unarchiveThread.mockResolvedValue({ success: true });
      await run(['channel', 'thread', 'archive', 'cht_a', '--channel', 'chn_b']);
      expect(archiveThread).toHaveBeenCalledWith({ channelId: 'chn_b', threadId: 'cht_a' });
      expect(output).toHaveBeenLastCalledWith({
        archived: true,
        channelId: 'chn_b',
        threadId: 'cht_a',
      });
      await run(['channel', 'thread', 'unarchive', 'cht_a', '--channel', 'chn_b']);
      expect(unarchiveThread).toHaveBeenCalledWith({ channelId: 'chn_b', threadId: 'cht_a' });
    });

    it('renames a Thread with --channel and requires a threadId', async () => {
      renameThread.mockResolvedValue({
        data: { threadId: 'cht_a', title: 'Realtime Voice (LiveKit)' },
        success: true,
      });
      await run([
        'channel',
        'thread',
        'rename',
        'cht_a',
        '--channel',
        'chn_b',
        '--title',
        'Realtime Voice (LiveKit)',
        '--json',
      ]);
      expect(renameThread).toHaveBeenCalledWith({
        channelId: 'chn_b',
        threadId: 'cht_a',
        title: 'Realtime Voice (LiveKit)',
      });
      expect(output).toHaveBeenLastCalledWith({
        channelId: 'chn_b',
        threadId: 'cht_a',
        title: 'Realtime Voice (LiveKit)',
      });
      await expect(
        run(['channel', 'thread', 'rename', '--channel', 'chn_b', '--title', 'Short']),
      ).rejects.toThrow('--channel requires a <threadId>');
      await expect(
        run(['channel', 'thread', 'rename', '   ', '--channel', 'chn_b', '--title', 'Short']),
      ).rejects.toThrow('--channel requires a <threadId>');
    });

    it('refuses thread rename without --channel outside a Channel run', async () => {
      await expect(run(['channel', 'thread', 'rename', '--title', 'Short'])).rejects.toThrow(
        'pass <threadId> and --channel',
      );
    });
  });

  it('moves the exchange, or the named messages, into a Thread as the running Agent', async () => {
    const gathered = { moved: 3, threadId: 'cht_new', title: 'Release plan' };
    gatherThread.mockResolvedValue(gathered);
    await run(['channel', 'thread', 'gather', '--title', 'Release plan', '--json']);
    expect(gatherThread).toHaveBeenLastCalledWith({ title: 'Release plan' });
    expect(output).toHaveBeenLastCalledWith(gathered);

    await run(['channel', 'thread', 'gather', 'msg-1', 'msg-2', '-t', 'Plan', '--requested']);
    expect(gatherThread).toHaveBeenLastCalledWith({
      messageIds: ['msg-1', 'msg-2'],
      requested: true,
      title: 'Plan',
    });
  });

  it('refuses to move messages into a Thread outside a Channel run', async () => {
    hasOperationToken.mockReturnValue(false);
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    await expect(run(['channel', 'thread', 'gather', '-t', 'Plan'])).rejects.toThrow(
      'needs a running Agent conversation',
    );
    vi.unstubAllEnvs();
    expect(gatherThread).not.toHaveBeenCalled();
  });

  it('renames the current or a named Thread in a Channel run', async () => {
    setThreadTitle.mockResolvedValue({ threadId: 'cht_cur', title: 'LiveKit Call' });
    await run(['channel', 'thread', 'rename', '--title', 'LiveKit Call', '--json']);
    expect(setThreadTitle).toHaveBeenLastCalledWith({
      threadId: undefined,
      title: 'LiveKit Call',
    });
    expect(output).toHaveBeenLastCalledWith({ threadId: 'cht_cur', title: 'LiveKit Call' });

    setThreadTitle.mockResolvedValue({ threadId: 'cht_other', title: 'Other Topic' });
    await run(['channel', 'thread', 'rename', 'cht_other', '-t', 'Other Topic', '--json']);
    expect(setThreadTitle).toHaveBeenLastCalledWith({
      threadId: 'cht_other',
      title: 'Other Topic',
    });
    expect(output).toHaveBeenLastCalledWith({ threadId: 'cht_other', title: 'Other Topic' });
  });

  it('keeps legacy flat Thread commands as hidden backward-compatible aliases', async () => {
    const program = new Command();
    registerChannelCommand(program);
    const channelCmd = program.commands.find((c) => c.name() === 'channel')!;
    const visibleNames = channelCmd
      .createHelp()
      .visibleCommands(channelCmd)
      .map((c) => c.name());

    expect(visibleNames).toContain('thread');
    for (const legacy of ['threads', 'create-thread', 'archive-thread', 'unarchive-thread']) {
      expect(visibleNames).not.toContain(legacy);
    }

    listThreads.mockResolvedValue({ nextBefore: null, threads: [] });
    await run(['channel', 'threads', '--active', '--limit', '2', '--json']);
    expect(listThreads).toHaveBeenCalledWith({ activeOnly: true, before: undefined, limit: 2 });

    startThread.mockResolvedValue({ messageId: 'm1', threadId: 'cht_1', title: 'Legacy' });
    await run([
      'channel',
      'create-thread',
      '--title',
      'Legacy',
      '-c',
      'Body',
      '--request-key',
      'k1',
    ]);
    expect(startThread).toHaveBeenCalledWith({
      agentId: undefined,
      content: 'Body',
      requestKey: 'k1',
      title: 'Legacy',
    });

    archiveThread.mockResolvedValue({ success: true });
    await run(['channel', 'archive-thread', 'cht_a', '--channel', 'chn_b']);
    expect(archiveThread).toHaveBeenCalledWith({ channelId: 'chn_b', threadId: 'cht_a' });

    unarchiveThread.mockResolvedValue({ success: true });
    await run(['channel', 'unarchive-thread', 'cht_a', '--channel', 'chn_b']);
    expect(unarchiveThread).toHaveBeenCalledWith({ channelId: 'chn_b', threadId: 'cht_a' });
  });
});
