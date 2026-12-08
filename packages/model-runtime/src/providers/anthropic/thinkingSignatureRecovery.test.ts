// @vitest-environment node
import Anthropic from '@anthropic-ai/sdk';
import { ValidationException } from '@aws-sdk/client-bedrock-runtime';
import { describe, expect, it, vi } from 'vitest';

import {
  isInvalidThinkingSignatureError,
  sendWithThinkingSignatureRecovery,
  stripThinkingBlocks,
} from './thinkingSignatureRecovery';

// The text Anthropic returns when the history-editing check refuses a replayed block.
const PREFIX_MISMATCH =
  'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header.';

const anthropicBadRequest = (message: string) =>
  new Anthropic.BadRequestError(
    400,
    { error: { message, type: 'invalid_request_error' }, type: 'error' },
    undefined,
    new Headers(),
  );

const bedrockValidation = (message: string) =>
  new ValidationException({ $metadata: { httpStatusCode: 400 }, message });

const history = () => [
  { content: 'Fix the failing test.', role: 'user' as const },
  {
    content: [
      { signature: 'sig-1', thinking: 'Run the suite first.', type: 'thinking' },
      { id: 'tool-1', input: {}, name: 'run', type: 'tool_use' },
    ],
    role: 'assistant' as const,
  },
  {
    content: [{ content: 'FAIL', tool_use_id: 'tool-1', type: 'tool_result' }],
    role: 'user' as const,
  },
  {
    content: [{ data: 'opaque', type: 'redacted_thinking' }],
    role: 'assistant' as const,
  },
];

describe('isInvalidThinkingSignatureError', () => {
  it.each([
    { error: anthropicBadRequest(PREFIX_MISMATCH), label: 'Anthropic, history changed' },
    {
      error: anthropicBadRequest('messages.3.content.0: Invalid `signature` in `thinking` block'),
      label: 'Anthropic, undecryptable signature',
    },
    { error: bedrockValidation(PREFIX_MISMATCH), label: 'Bedrock ValidationException' },
  ])('recognizes $label', ({ error }) => {
    expect(isInvalidThinkingSignatureError(error)).toBe(true);
  });

  it.each([
    { error: anthropicBadRequest('max_tokens: Field required'), label: 'another 400' },
    {
      error: new Anthropic.InternalServerError(
        500,
        { error: { message: PREFIX_MISMATCH } },
        undefined,
        new Headers(),
      ),
      label: 'a 500 carrying the same text',
    },
    { error: new Error('socket hang up'), label: 'a network error' },
    { error: undefined, label: 'nothing' },
  ])('ignores $label', ({ error }) => {
    expect(isInvalidThinkingSignatureError(error)).toBe(false);
  });
});

describe('stripThinkingBlocks', () => {
  it('keeps text and tool blocks, drops thinking, and drops a turn left empty', () => {
    expect(stripThinkingBlocks(history())).toEqual([
      { content: 'Fix the failing test.', role: 'user' },
      { content: [{ id: 'tool-1', input: {}, name: 'run', type: 'tool_use' }], role: 'assistant' },
      { content: [{ content: 'FAIL', tool_use_id: 'tool-1', type: 'tool_result' }], role: 'user' },
    ]);
  });
});

describe('sendWithThinkingSignatureRecovery', () => {
  it('sends once more without thinking when Claude refuses the replayed signature', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(anthropicBadRequest(PREFIX_MISMATCH))
      .mockResolvedValueOnce('ok');
    const onRetry = vi.fn();
    const payload = { messages: history(), model: 'claude-opus-5-5' };

    await expect(
      sendWithThinkingSignatureRecovery({ models: ['claude-opus-5-5'], onRetry, payload, send }),
    ).resolves.toBe('ok');

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe(payload);
    expect(send.mock.calls[1][0]).toEqual({ ...payload, messages: stripThinkingBlocks(history()) });
    expect(onRetry).toHaveBeenCalledWith(send.mock.calls[1][0], expect.any(Error));
  });

  it('surfaces the retry error when the stripped request fails too', async () => {
    const retryError = anthropicBadRequest('max_tokens: Field required');
    const send = vi
      .fn()
      .mockRejectedValueOnce(anthropicBadRequest(PREFIX_MISMATCH))
      .mockRejectedValueOnce(retryError);

    await expect(
      sendWithThinkingSignatureRecovery({
        models: ['claude-opus-5-5'],
        payload: { messages: history() },
        send,
      }),
    ).rejects.toBe(retryError);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      error: anthropicBadRequest('max_tokens: Field required'),
      label: 'any other error',
      messages: history(),
      models: ['claude-opus-5-5'],
    },
    {
      error: anthropicBadRequest(PREFIX_MISMATCH),
      label: 'a non-Claude model',
      messages: history(),
      models: ['deepseek-v4-pro'],
    },
    {
      error: anthropicBadRequest(PREFIX_MISMATCH),
      label: 'a request without thinking blocks',
      messages: stripThinkingBlocks(history()),
      models: ['claude-opus-5-5'],
    },
  ])('rethrows without retrying for $label', async ({ error, messages, models }) => {
    const send = vi.fn().mockRejectedValue(error);

    await expect(
      sendWithThinkingSignatureRecovery({ models, payload: { messages }, send }),
    ).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('recognizes Claude by the mapped request model when the logical id is custom', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(bedrockValidation(PREFIX_MISMATCH))
      .mockResolvedValueOnce('ok');

    await expect(
      sendWithThinkingSignatureRecovery({
        models: ['global.anthropic.claude-opus-5-5', 'my-team-opus'],
        payload: { messages: history() },
        send,
      }),
    ).resolves.toBe('ok');
  });
});
