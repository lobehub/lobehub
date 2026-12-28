import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerTopicExportCommand } from './export';

const { query, write } = vi.hoisted(() => ({ query: vi.fn(), write: vi.fn() }));
vi.mock('../../api/client', () => ({
  getTrpcClient: () => ({ topic: { getTopicTranscript: { query } } }),
}));
vi.mock('../../api/workspaceRef', () => ({ resolveWorkspaceRef: () => undefined }));
vi.mock('node:fs/promises', () => ({ writeFile: write }));

const run = (...args: string[]) => {
  const cli = new Command();
  registerTopicExportCommand(cli);
  return cli.parseAsync(['export', 'topic', '--output', 'export.json', ...args], { from: 'user' });
};
const topic = { id: 'topic', title: 'Mixed history', userId: 'private-user' };
const item = {
  content: 'question',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  files: [{ id: 'file', fileType: 'text/plain', name: 'notes', size: 7, url: 'private-url' }],
  id: 'u',
  metadata: { activeBranchIndex: 1, customRoute: 'private-route' },
  role: 'user',
  threadId: null,
  toolCallId: null,
  usage: null,
};
const child = {
  ...item,
  content: '',
  id: 'a',
  role: 'assistant',
  files: [],
  parentId: 'u',
  metadata: { operationId: 'op', signature: 'private-key' },
  reasoning: { signature: 'private-reasoning' },
  tools: [
    {
      id: 'call',
      apiName: 'read',
      identifier: 'files',
      arguments: 'private-arguments',
      thoughtSignature: 'private-tool',
    },
  ],
};
const transcript = {
  items: [item, child, { ...child, id: 'b', threadId: 'thread' }],
  topic,
  total: 3,
};

describe('topic export', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('keeps the default ATIF restrictions and requests no additional data', async () => {
    query.mockResolvedValueOnce(transcript);
    await expect(run()).rejects.toThrow('without threads');
    expect(query.mock.calls[0][0]).not.toHaveProperty('includeFiles');
    expect(write).not.toHaveBeenCalled();
  });

  it('writes ATIF as before, also for a page that repeats a row', async () => {
    query
      .mockResolvedValueOnce({ items: [item], topic, total: 2 })
      .mockResolvedValueOnce({ items: [item], topic, total: 2 });
    await run();
    expect(write).toHaveBeenCalledExactlyOnceWith('export.json', expect.any(String), 'utf8');
  });

  it('exports a paged conversation with sibling and thread links, withholding private fields', async () => {
    query
      .mockResolvedValueOnce({ ...transcript, items: [item] })
      .mockResolvedValueOnce({ ...transcript, items: transcript.items.slice(1) });
    await run('--format', 'json');
    expect(query.mock.calls.map(([input]) => [input.offset, input.includeFiles])).toEqual([
      [0, true],
      [1, true],
    ]);
    const [name, content, options] = write.mock.calls[0];
    expect(name).toBe('export.json');
    expect(options.mode).toBe(0o600);
    expect(content).not.toContain('private-');
    expect(JSON.parse(content)).toMatchObject({
      messages: [
        { id: 'u', activeBranchIndex: 1, files: [{ id: 'file' }] },
        { id: 'a', parentId: 'u', content: '', operationId: 'op', tools: [{ id: 'call' }] },
        { id: 'b', parentId: 'u', threadId: 'thread' },
      ],
      topic: { id: 'topic', title: 'Mixed history' },
    });
  });

  it('fails closed on a repeated row or an older server without attachment support', async () => {
    query.mockResolvedValueOnce({ items: [item, item], topic, total: 2 });
    await expect(run('--format', 'json')).rejects.toThrow('changed');
    query.mockResolvedValueOnce({ items: [{ ...item, files: undefined }], topic, total: 1 });
    await expect(run('--format', 'json')).rejects.toThrow('attachment references');
    expect(write).not.toHaveBeenCalled();
  });
});
