import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { readOrAnswerToolInput } from '../../api/agentLoop';
import { parseToolAnswer } from './input';

const { client, getTrpcClient } = vi.hoisted(() => {
  const client = { agentLoop: { answerInput: { mutate: vi.fn() }, getInput: { query: vi.fn() } } };
  return { client, getTrpcClient: vi.fn(async () => client) };
});
vi.mock('../../api/client', () => ({ getTrpcClient }));
describe('lh agent input', () => {
  it('accepts a bounded answer only on stdin and reuses its command id', async () => {
    const reply = {
      version: 2,
      round: 1,
      commandId: 'input-1',
      responses: { a: { action: 'accept', content: { answer: 'private' } } },
    };
    const raw = JSON.stringify(reply);
    const body = await parseToolAnswer(Readable.from([raw.slice(0, 13), raw.slice(13)]));
    const send = client.agentLoop.answerInput.mutate;
    send.mockResolvedValue({ accepted: true, duplicate: false, version: 3 });
    expect(await readOrAnswerToolInput('a/b', 'workspace', body)).toMatchObject({ accepted: true });
    expect(getTrpcClient).toHaveBeenCalledWith('workspace');
    expect(send).toHaveBeenCalledWith(
      { actionId: 'a/b', body: reply },
      { signal: expect.any(AbortSignal) },
    );
  });
  it('queries the private input challenge over the same scoped client', async () => {
    const question = { round: 1, version: 2, requests: {} };
    client.agentLoop.getInput.query.mockResolvedValue(question);
    expect(await readOrAnswerToolInput('a', 'workspace')).toEqual(question);
    expect(client.agentLoop.getInput.query).toHaveBeenCalledWith(
      { actionId: 'a' },
      { signal: expect.any(AbortSignal) },
    );
  });
  it('does not echo a malformed answer or submit an oversize request', async () => {
    await expect(parseToolAnswer(Readable.from(['private secret']))).rejects.toThrow(
      'Expected JSON',
    );
    await expect(parseToolAnswer(Readable.from(['a'.repeat(262145)]))).rejects.toThrow('exceeds');
    await expect(readOrAnswerToolInput('..')).rejects.toThrow('Invalid action');
  });
});
