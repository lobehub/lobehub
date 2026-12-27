import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerTopicCommand } from '../topic';

const { client, mockGetTrpcClient } = vi.hoisted(() => ({
  client: {
    work: { linkTopicPullRequest: { mutate: vi.fn() } },
  },
  mockGetTrpcClient: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../../api/workspaceRef', () => ({ resolveWorkspaceRef: vi.fn(async () => undefined) }));

const PR_URL = 'https://github.com/lobehub/lobehub/pull/123';

const run = async (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerTopicCommand(program);
  await program.parseAsync(['node', 'lh', ...args]);
};

describe('lh topic link-pr', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let logged: string[];

  beforeEach(() => {
    // `vi.restoreAllMocks()` only restores spies; plain `vi.fn()` mocks keep their
    // call history, so clear it before each case.
    vi.clearAllMocks();
    mockGetTrpcClient.mockResolvedValue(client);
    client.work.linkTopicPullRequest.mutate.mockResolvedValue({
      identifier: 'lobehub/lobehub#123',
      linked: true,
    });
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => {
      logged.push(parts.join(' '));
    });
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('links the PR by hand to the given topic, like pasting it in the app', async () => {
    await run('topic', 'link-pr', PR_URL, '--topic-id', 'tpc-a', '--title', 'Fix it');

    expect(client.work.linkTopicPullRequest.mutate).toHaveBeenCalledWith({
      source: 'manual',
      title: 'Fix it',
      topicId: 'tpc-a',
      url: PR_URL,
    });
    expect(logged.join('\n')).toMatch(/Linked .*lobehub\/lobehub#123.* to tpc-a/);
  });

  it('defaults to the conversation it runs in', async () => {
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc-here');

    await run('topic', 'link-pr', PR_URL);

    expect(client.work.linkTopicPullRequest.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ topicId: 'tpc-here' }),
    );
  });

  it('needs a topic', async () => {
    vi.stubEnv('LOBEHUB_TOPIC_ID', '');

    await run('topic', 'link-pr', PR_URL);

    expect(exit).toHaveBeenCalledWith(1);
    expect(vi.mocked(log.error).mock.calls[0][0]).toMatch(/--topic-id/);
    expect(client.work.linkTopicPullRequest.mutate).not.toHaveBeenCalled();
  });

  it('fails when the server could not write the link', async () => {
    client.work.linkTopicPullRequest.mutate.mockResolvedValue({
      identifier: 'lobehub/lobehub#123',
      linked: false,
    });

    await run('topic', 'link-pr', PR_URL, '--topic-id', 'tpc-a');

    expect(exit).toHaveBeenCalledWith(1);
    expect(vi.mocked(log.error).mock.calls[0][0]).toMatch(/Could not link/);
  });

  it('reports a rejected URL instead of a stack trace', async () => {
    client.work.linkTopicPullRequest.mutate.mockRejectedValue(
      new Error('Not a GitHub pull request URL'),
    );

    await run('topic', 'link-pr', 'https://example.com', '--topic-id', 'tpc-a');

    expect(exit).toHaveBeenCalledWith(1);
    expect(vi.mocked(log.error).mock.calls[0][0]).toBe('Not a GitHub pull request URL');
  });

  it('prints JSON with --json', async () => {
    await run('topic', 'link-pr', PR_URL, '--topic-id', 'tpc-a', '--json');

    expect(JSON.parse(logged.join('\n'))).toEqual({
      identifier: 'lobehub/lobehub#123',
      linked: true,
      topicId: 'tpc-a',
    });
  });
});
