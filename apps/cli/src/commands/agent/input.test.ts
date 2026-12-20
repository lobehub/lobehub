import { Readable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { readOrAnswerToolInput } from '../../api/agentLoop';
import { parseToolAnswer } from './input';

vi.mock('../../api/http', () => ({
  resolveAgentStreamAuthInfo: async (workspace?: string) => ({
    serverUrl: 'http://127.0.0.1:3010',
    headers: { 'X-Workspace': workspace },
  }),
}));
afterEach(() => vi.unstubAllGlobals());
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
    const send = vi
      .fn()
      .mockResolvedValue(Response.json({ accepted: true, duplicate: false, version: 3 }));
    vi.stubGlobal('fetch', send);
    expect(await readOrAnswerToolInput('a/b', 'workspace', body)).toMatchObject({ accepted: true });
    expect(send).toHaveBeenCalledWith(
      'http://127.0.0.1:3010/api/loop/v1/actions/a%2Fb/input',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({ 'X-Workspace': 'workspace' }),
        body: expect.any(String),
      }),
    );
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual(reply);
  });
  it('does not echo a malformed answer or submit an oversize request', async () => {
    await expect(parseToolAnswer(Readable.from(['private secret']))).rejects.toThrow(
      'Expected JSON',
    );
    await expect(parseToolAnswer(Readable.from(['a'.repeat(262145)]))).rejects.toThrow('exceeds');
    await expect(readOrAnswerToolInput('..')).rejects.toThrow('Invalid action');
  });
});
