import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { cancelClaudeCodeQueuedMessage } from './cancelQueuedMessage';
import { ClaudeCodeLiveInput } from './liveInput';

const createLiveInput = () => {
  const stdin = new PassThrough();
  const written: any[] = [];
  stdin.on('data', (chunk: Buffer) => {
    for (const raw of chunk.toString().split('\n')) if (raw) written.push(JSON.parse(raw));
  });
  const live = new ClaudeCodeLiveInput(stdin);
  return { live, send: live.sendControlRequest.bind(live), written };
};

/** Claude Code's answer, as recorded from `claude` 2.1.337. */
const answer = (requestId: string, response: Record<string, unknown>) =>
  `${JSON.stringify({ response: { request_id: requestId, ...response }, type: 'control_response' })}\n`;

describe('cancelClaudeCodeQueuedMessage', () => {
  it('resolves true when Claude Code dropped the message', async () => {
    const { live, send, written } = createLiveInput();
    const cancelling = cancelClaudeCodeQueuedMessage(send, 'msg-1');

    await expect.poll(() => written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      request: { message_uuid: 'msg-1', subtype: 'cancel_async_message' },
      type: 'control_request',
    });
    live.observe(
      answer(written[0].request_id, {
        response: { cancelled: true, message_uuid: 'msg-1' },
        subtype: 'success',
      }),
    );
    await expect(cancelling).resolves.toBe(true);
  });

  it('resolves false when Claude Code already read it', async () => {
    const { live, send, written } = createLiveInput();
    const cancelling = cancelClaudeCodeQueuedMessage(send, 'msg-1');

    await expect.poll(() => written).toHaveLength(1);
    live.observe(
      answer(written[0].request_id, { response: { cancelled: false }, subtype: 'success' }),
    );
    await expect(cancelling).resolves.toBe(false);
  });

  it('throws once the session input closed', async () => {
    await expect(cancelClaudeCodeQueuedMessage(() => undefined, 'msg-1')).rejects.toThrow(
      'no longer takes input',
    );
  });

  it('throws when Claude Code never answers', async () => {
    const { send } = createLiveInput();
    await expect(cancelClaudeCodeQueuedMessage(send, 'msg-1', { timeoutMs: 10 })).rejects.toThrow(
      'did not answer the cancel request',
    );
  });
});
