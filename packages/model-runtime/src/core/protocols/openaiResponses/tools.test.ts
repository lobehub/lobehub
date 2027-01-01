import { describe, expect, it } from 'vitest';

import type { ChatCompletionTool } from '../../../types';
import { convertChatCompletionToolToResponseTool } from './tools';

const tool = (parameters: Record<string, any>, extra: Record<string, unknown> = {}) =>
  ({
    function: { description: 'test tool', name: 'test____tool', parameters, ...extra },
    type: 'function',
  }) as ChatCompletionTool;

/** The shape of Agent Documents `modifyNodes`: a union of operation variants. */
const modifyNodesParameters = {
  properties: {
    id: { type: 'string' },
    operations: {
      items: {
        oneOf: [
          {
            properties: {
              action: { const: 'insert', type: 'string' },
              beforeId: { type: 'string' },
              litexml: { type: 'string' },
            },
            required: ['action', 'beforeId', 'litexml'],
            type: 'object',
          },
          {
            properties: {
              action: { const: 'modify', type: 'string' },
              litexml: {
                oneOf: [{ type: 'string' }, { items: { type: 'string' }, type: 'array' }],
              },
            },
            required: ['action', 'litexml'],
            type: 'object',
          },
        ],
      },
      minItems: 1,
      type: 'array',
    },
  },
  required: ['id', 'operations'],
  type: 'object',
};

describe('convertChatCompletionToolToResponseTool', () => {
  // Production: Channel `postMessage` declares `progress` optional and refuses it next to
  // `channelId`. Without `strict`, the Responses API made every property required, so GPT had to
  // send both and all 20 posts of a run were refused.
  it.each([
    [
      'an optional property',
      {
        additionalProperties: false,
        properties: {
          channelId: { type: 'string' },
          progress: { enum: ['update', 'action'], type: 'string' },
        },
        required: ['channelId'],
        type: 'object',
      },
    ],
    [
      'only required properties',
      { properties: { query: { type: 'string' } }, required: ['query'], type: 'object' },
    ],
    ['no properties', { properties: {}, type: 'object' }],
    // `additional_tools` items refuse these two when `strict` is omitted.
    ['a union', modifyNodesParameters],
    [
      'uniqueItems',
      {
        properties: { tags: { items: { type: 'string' }, type: 'array', uniqueItems: true } },
        required: ['tags'],
        type: 'object',
      },
    ],
  ])('declares a tool non-strict and keeps its schema: %s', (_, parameters) => {
    expect(convertChatCompletionToolToResponseTool(tool(parameters))).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters,
      strict: false,
      type: 'function',
    });
  });

  it('declares a tool without parameters non-strict', () => {
    expect(
      convertChatCompletionToolToResponseTool({ function: { name: 'ping' }, type: 'function' }),
    ).toEqual({ name: 'ping', strict: false, type: 'function' });
  });

  it.each([
    [true, true],
    [false, false],
    [null, false],
  ])('turns a strict of %s from the caller into %s', (strict, expected) => {
    expect(
      convertChatCompletionToolToResponseTool(tool({ properties: {}, type: 'object' }, { strict })),
    ).toMatchObject({ strict: expected });
  });

  it('passes a native tool through', () => {
    expect(
      convertChatCompletionToolToResponseTool({
        type: 'web_search',
      } as unknown as ChatCompletionTool),
    ).toEqual({ type: 'web_search' });
  });
});
