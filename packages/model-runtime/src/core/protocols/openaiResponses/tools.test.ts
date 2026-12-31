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
  it('keeps the exact serialization of a schema strict mode can express', () => {
    const parameters = {
      properties: {
        mode: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        query: { type: 'string' },
      },
      required: ['mode', 'query'],
      type: 'object',
    };

    const converted = convertChatCompletionToolToResponseTool(tool(parameters));

    expect(converted).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters,
      type: 'function',
    });
    expect(converted).not.toHaveProperty('strict');
  });

  // Production: Channel `postMessage` declares `progress` optional and refuses it next to
  // `channelId`. Strict mode made every property required, so GPT had to send both and all
  // 20 posts of a run were refused.
  it('declares a schema with an optional property non-strict, so the model can omit it', () => {
    const parameters = {
      additionalProperties: false,
      properties: {
        channelId: { type: 'string' },
        content: { type: 'string' },
        progress: { enum: ['update', 'action'], type: 'string' },
      },
      required: ['channelId', 'content'],
      type: 'object',
    };

    expect(convertChatCompletionToolToResponseTool(tool(parameters))).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters,
      strict: false,
      type: 'function',
    });
  });

  it.each([
    ['no required list', { properties: { a: { type: 'string' } } }],
    [
      'an optional property of an array item',
      {
        properties: {
          list: {
            items: { properties: { a: { type: 'string' } }, required: [], type: 'object' },
            type: 'array',
          },
        },
        required: ['list'],
      },
    ],
    [
      'an object that lists no properties',
      { properties: { params: { type: 'object' } }, required: ['params'] },
    ],
    [
      'a nullable object that lists no properties',
      { properties: { params: { type: ['object', 'null'] } }, required: ['params'] },
    ],
    [
      'a map',
      {
        properties: {
          env: { additionalProperties: { type: 'string' }, properties: {}, type: 'object' },
        },
        required: ['env'],
      },
    ],
  ])('declares a schema strict mode would tighten non-strict: %s', (_, parameters) => {
    expect(
      convertChatCompletionToolToResponseTool(tool({ type: 'object', ...parameters })),
    ).toMatchObject({ strict: false });
  });

  it('keeps a tool that takes no arguments as it was', () => {
    expect(
      convertChatCompletionToolToResponseTool(tool({ properties: {}, type: 'object' })),
    ).not.toHaveProperty('strict');
  });

  it('declares a union schema such as modifyNodes non-strict', () => {
    expect(convertChatCompletionToolToResponseTool(tool(modifyNodesParameters))).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters: modifyNodesParameters,
      strict: false,
      type: 'function',
    });
  });

  it.each([
    ['a property', { properties: { value: { oneOf: [{ type: 'string' }, { type: 'number' }] } } }],
    [
      'array items',
      { properties: { list: { items: { allOf: [{ type: 'string' }] }, type: 'array' } } },
    ],
    ['a definition', { $defs: { node: { not: { type: 'null' } } }, properties: {} }],
    [
      'an anyOf branch',
      { properties: { value: { anyOf: [{ if: { type: 'string' } }, { type: 'null' }] } } },
    ],
    ['the root', { oneOf: [{ required: ['a'] }, { required: ['b'] }], properties: {} }],
  ])('finds an unsupported keyword nested in %s', (_, parameters) => {
    expect(
      convertChatCompletionToolToResponseTool(tool({ type: 'object', ...parameters })),
    ).toMatchObject({ strict: false });
  });

  it('declares a root anyOf non-strict, since strict mode needs an object root', () => {
    const parameters = {
      anyOf: [
        {
          properties: { kind: { const: 'a', type: 'string' } },
          required: ['kind'],
          type: 'object',
        },
        {
          properties: { kind: { const: 'b', type: 'string' } },
          required: ['kind'],
          type: 'object',
        },
      ],
    };

    expect(convertChatCompletionToolToResponseTool(tool(parameters))).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters,
      strict: false,
      type: 'function',
    });
  });

  it('declares an array with uniqueItems non-strict and keeps the constraint', () => {
    const parameters = {
      properties: {
        filter: {
          properties: {
            tags: { items: { type: 'string' }, type: 'array', uniqueItems: true },
          },
          type: 'object',
        },
      },
      required: ['filter'],
      type: 'object',
    };

    expect(convertChatCompletionToolToResponseTool(tool(parameters))).toEqual({
      description: 'test tool',
      name: 'test____tool',
      parameters,
      strict: false,
      type: 'function',
    });
  });

  it('treats property names and enum values as data, not keywords', () => {
    const parameters = {
      properties: {
        not: { type: 'boolean' },
        shape: { const: { oneOf: [] }, type: 'string' },
        variant: { enum: ['oneOf', 'allOf'], type: 'string' },
      },
      required: ['not', 'shape', 'variant'],
      type: 'object',
    };

    expect(convertChatCompletionToolToResponseTool(tool(parameters))).not.toHaveProperty('strict');
  });

  it('keeps a strict flag the caller set', () => {
    expect(
      convertChatCompletionToolToResponseTool(tool(modifyNodesParameters, { strict: true })),
    ).toMatchObject({ strict: true });
    expect(
      convertChatCompletionToolToResponseTool(tool({ type: 'object' }, { strict: false })),
    ).toMatchObject({ strict: false });
  });

  it('passes a native tool through', () => {
    expect(
      convertChatCompletionToolToResponseTool({
        type: 'web_search',
      } as unknown as ChatCompletionTool),
    ).toEqual({ type: 'web_search' });
  });

  it('leaves a tool without parameters alone', () => {
    expect(
      convertChatCompletionToolToResponseTool({
        function: { name: 'ping' },
        type: 'function',
      }),
    ).toEqual({ name: 'ping', type: 'function' });
  });
});
