import { describe, expect, it } from 'vitest';

import { anthropicToolChoiceOf, buildAnthropicMessage } from './model-gateway.anthropic';
import { collectGatewayResult } from './model-gateway.result';
import { protocolStream, SAMPLE_TURN } from './model-gateway.test-helpers';

describe('buildAnthropicMessage', () => {
  it('assembles a whole turn into one Messages API response', async () => {
    const result = await collectGatewayResult(protocolStream(SAMPLE_TURN));

    expect(
      buildAnthropicMessage(result, { id: 'msg_1', model: 'anthropic/claude-sonnet' }),
    ).toEqual({
      content: [
        { signature: 'sig-1', thinking: 'Let me check. ', type: 'thinking' },
        { text: 'Checking the weather', type: 'text' },
        { id: 'call_a', input: { city: 'Paris' }, name: 'get_weather', type: 'tool_use' },
      ],
      id: 'msg_1',
      model: 'anthropic/claude-sonnet',
      role: 'assistant',
      stop_reason: 'tool_use',
      stop_sequence: null,
      type: 'message',
      // Anthropic counts cache reads apart from input_tokens.
      usage: { cache_read_input_tokens: 4, input_tokens: 6, output_tokens: 5 },
    });
  });

  it('reports a turn cut short by the token limit as max_tokens', async () => {
    const result = await collectGatewayResult(
      protocolStream([
        { data: 'cut', type: 'text' },
        { data: 'length', type: 'stop' },
      ]),
    );

    expect(buildAnthropicMessage(result, { id: 'msg_2', model: 'x/y' })).toMatchObject({
      content: [{ text: 'cut', type: 'text' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 0, output_tokens: 0 },
    });
  });
});

describe('anthropicToolChoiceOf', () => {
  it.each([
    [{ type: 'auto' }, 'auto'],
    [{ type: 'any' }, 'required'],
    [{ type: 'none' }, 'none'],
    [
      { name: 'lookup', type: 'tool' },
      { function: { name: 'lookup' }, type: 'function' },
    ],
    [{ type: 'tool' }, undefined],
    ['auto', undefined],
  ])('maps %j', (choice, expected) => {
    expect(anthropicToolChoiceOf(choice)).toEqual(expected);
  });
});
