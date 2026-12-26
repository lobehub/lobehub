import { PassThrough } from 'node:stream';

import { ClaudeCodeLiveInput } from '@lobechat/heterogeneous-agents/spawn';
import { describe, expect, it, vi } from 'vitest';

import { HETERO_CANCEL_STEER_COMMAND } from './heteroCancelSteer';
import { dispatchHeteroControl } from './heteroControl';

const createLiveInput = () => {
  const stdin = new PassThrough();
  const written: any[] = [];
  stdin.on('data', (chunk: Buffer) => {
    for (const raw of chunk.toString().split('\n')) if (raw) written.push(JSON.parse(raw));
  });
  return { live: new ClaudeCodeLiveInput(stdin), written };
};

/** Claude Code's answer, as recorded from `claude` 2.1.337. */
const answer = (requestId: string, response: Record<string, unknown>) =>
  `${JSON.stringify({ response: { request_id: requestId, ...response }, type: 'control_response' })}\n`;

const cancel = (live: ClaudeCodeLiveInput | undefined, params: unknown) =>
  dispatchHeteroControl(
    { command: HETERO_CANCEL_STEER_COMMAND, createdAt: 1, id: 'ctl-1', params },
    {
      operationId: 'op-1',
      sendControlRequest: (request) => live?.sendControlRequest(request),
      signal: new AbortController().signal,
    },
  );

describe('cancel_steer control handler', () => {
  it('asks Claude Code to drop the message and reports that it did', async () => {
    const { live, written } = createLiveInput();
    const report = cancel(live, { messageId: 'msg-1' });

    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toEqual({
      request: { message_uuid: 'msg-1', subtype: 'cancel_async_message' },
      request_id: expect.any(String),
      type: 'control_request',
    });
    live.observe(
      answer(written[0].request_id, {
        response: { cancelled: true, message_uuid: 'msg-1' },
        subtype: 'success',
      }),
    );

    await expect(report).resolves.toEqual({ data: { cancelled: true }, status: 'ok' });
  });

  it('reports a message Claude Code already read', async () => {
    const { live, written } = createLiveInput();
    const report = cancel(live, { messageId: 'msg-1' });

    await vi.waitFor(() => expect(written).toHaveLength(1));
    live.observe(
      answer(written[0].request_id, { response: { cancelled: false }, subtype: 'success' }),
    );

    await expect(report).resolves.toEqual({ data: { cancelled: false }, status: 'ok' });
  });

  it('refuses a request without a message id', async () => {
    const { live, written } = createLiveInput();

    await expect(cancel(live, {})).resolves.toMatchObject({ status: 'error' });
    expect(written).toHaveLength(0);
  });
});
