// @vitest-environment node
import { BedrockRuntimeClient, type InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GenerateObjectSchema } from '../../types';
import { LobeAnthropicAI } from '../anthropic';
import { LobeBedrockAI } from '../bedrock';
import { LobeOpenRouterAI } from '../openrouter';

const messages = [{ content: 'Suggest changes', role: 'user' as const }];
const model = 'claude-sonnet-5-5';
const fields = {
  prompt: { description: 'Request', maxLength: 200, minLength: 1, type: 'string' },
  title: { description: 'Label', maxLength: 40, minLength: 1, type: 'string' },
};
const items = {
  additionalProperties: false,
  properties: fields,
  required: ['title', 'prompt'],
  type: 'object',
};
const schema: GenerateObjectSchema = {
  name: 'BuilderSuggestion',
  schema: {
    additionalProperties: false,
    properties: { suggestions: { items, maxItems: 3, type: 'array' } },
    required: ['suggestions'],
    type: 'object',
  },
  strict: true,
};
const response = {
  content: [{ input: { suggestions: [] }, name: schema.name, type: 'tool_use' }],
};

describe('BuilderSuggestion request bodies', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['anthropic', 'gateway'])(
    'removes only maxItems on strict Anthropic tools via %s',
    async (id) => {
      const runtime = new LobeAnthropicAI({ apiKey: 'test', id });
      const create = vi.spyOn(runtime.client.messages, 'create').mockResolvedValue(response as any);
      const original = structuredClone(schema);

      await runtime.generateObject({ messages, model, schema });

      expect(create.mock.calls[0][0]).toMatchObject({
        tool_choice: { type: 'auto' },
        tools: [
          {
            input_schema: {
              ...original.schema,
              properties: {
                suggestions: { items: original.schema.properties.suggestions.items, type: 'array' },
              },
            },
            name: schema.name,
            strict: true,
          },
        ],
      });
      expect(create.mock.calls[0][0].tools![0]).not.toHaveProperty(
        'input_schema.properties.suggestions.maxItems',
      );
      expect(schema).toEqual(original);
    },
  );

  it('omits array and string limits for strict Bedrock tools after model mapping', async () => {
    const modelId = 'global.anthropic.claude-sonnet-5-5';
    const runtime = new LobeBedrockAI({ apiKey: 'test', modelIdMapping: { alias: modelId } });
    const send = vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockResolvedValue({
      body: new TextEncoder().encode(JSON.stringify(response)),
    } as any);
    const original = structuredClone(schema);

    await runtime.generateObject({ messages, model: 'alias', schema });

    const command = send.mock.calls[0][0] as InvokeModelCommand;
    expect(command.input.modelId).toBe(modelId);
    const body = JSON.parse(String(command.input.body));
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.tools[0].strict).toBe(true);
    expect(body.tools[0].input_schema).toEqual({
      ...original.schema,
      properties: {
        suggestions: {
          items: {
            ...items,
            properties: {
              prompt: { description: 'Request', type: 'string' },
              title: { description: 'Label', type: 'string' },
            },
          },
          type: 'array',
        },
      },
    });
    expect(schema).toEqual(original);
  });

  it.each([
    { model: 'claude-sonnet-4-6', schema },
    { model, schema: { ...schema, strict: false } },
    { model, schema: { ...schema, name: 'OtherTool' } },
  ])(
    'preserves the original constraints for $model / $schema.name / strict=$schema.strict',
    async (params) => {
      const runtime = new LobeAnthropicAI({ apiKey: 'test' });
      const create = vi.spyOn(runtime.client.messages, 'create').mockResolvedValue(response as any);
      const original = structuredClone(params.schema.schema);

      await runtime.generateObject({ messages, ...params });

      expect(create.mock.calls[0][0].tools![0]).toMatchObject({ input_schema: original });
    },
  );

  it('keeps the full OpenRouter JSON schema and fallback function parameters', async () => {
    const runtime = new LobeOpenRouterAI({ apiKey: 'test' });
    const create = vi
      .spyOn(runtime.client.chat.completions, 'create')
      .mockRejectedValueOnce(new Error('response_format type json_schema is unavailable'))
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              tool_calls: [{ function: { arguments: '{"suggestions":[]}', name: schema.name } }],
            },
          },
        ],
      } as any);
    const original = structuredClone(schema);

    await runtime.generateObject({ messages, model: 'anthropic/claude-sonnet-5.5', schema });

    expect(create.mock.calls[0][0].response_format).toEqual({
      json_schema: original,
      type: 'json_schema',
    });
    expect(create.mock.calls[1][0].tools![0]).toMatchObject({
      function: { parameters: original.schema },
    });
    expect(schema).toEqual(original);
  });
});
