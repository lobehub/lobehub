import { describe, expect, it } from 'vitest';

import { CreateRunRequestSchema, SubmitRunToolResultsRequestSchema } from './run.type';
import { ObjectGenerationRequestSchema, TextGenerationRequestSchema } from './text-generation.type';

const run = { agentId: 'agt-1', input: 'hi' };
const object = { prompt: 'p', schema: { properties: {}, type: 'object' as const } };

describe('caller metadata', () => {
  it('is accepted on runs, text and object generations', () => {
    const metadata = {
      'acme.debugUrl': 'https://acme.example/s/1',
      'acme:part': 3,
      'retry': false,
    };

    expect(CreateRunRequestSchema.parse({ ...run, metadata }).metadata).toEqual(metadata);
    expect(TextGenerationRequestSchema.parse({ metadata, prompt: 'p' }).metadata).toEqual(metadata);
    expect(ObjectGenerationRequestSchema.parse({ ...object, metadata }).metadata).toEqual(metadata);
  });

  it('refuses more than 32 keys', () => {
    const metadata = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i]));

    expect(CreateRunRequestSchema.safeParse({ ...run, metadata }).success).toBe(false);
  });

  it('refuses keys outside the allowed characters or longer than 64', () => {
    for (const key of ['has space', 'emoji😀', 'k'.repeat(65), ''])
      expect(CreateRunRequestSchema.safeParse({ ...run, metadata: { [key]: 1 } }).success).toBe(
        false,
      );
  });

  it('refuses string values over 512 characters and nested values', () => {
    expect(
      CreateRunRequestSchema.safeParse({ ...run, metadata: { k: 'x'.repeat(513) } }).success,
    ).toBe(false);
    expect(CreateRunRequestSchema.safeParse({ ...run, metadata: { k: { a: 1 } } }).success).toBe(
      false,
    );
  });

  it('is not taken on a scheduled run, which has no run to carry it yet', () => {
    expect(
      CreateRunRequestSchema.safeParse({
        ...run,
        metadata: { k: 1 },
        scheduledAt: '2099-01-01T00:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('tool result timings', () => {
  it('accepts the times the caller took to receive and compute a result', () => {
    const timings = {
      clientReceivedAt: '2026-12-17T00:00:02.000Z',
      computeFinishedAt: '2026-12-17T00:00:17.000+08:00',
      computeStartedAt: '2026-12-17T00:00:03.000Z',
    };

    const parsed = SubmitRunToolResultsRequestSchema.parse({
      results: [{ callId: 'toolu_1', output: 'ok', timings }],
    });

    expect(parsed.results[0].timings).toEqual(timings);
  });

  it('accepts a result whose timings are malformed, dropping what it cannot read', () => {
    const parsed = SubmitRunToolResultsRequestSchema.safeParse({
      results: [
        {
          callId: 'toolu_1',
          output: 'ok',
          timings: {
            clientReceivedAt: 'yesterday',
            computeFinishedAt: '2026-12-17T00:00:17.000Z',
            computeStartedAt: 12,
            vendorField: true,
          },
        },
        { callId: 'toolu_2', output: 'ok', timings: 'soon' },
      ],
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.results[0].timings).toEqual({
      computeFinishedAt: '2026-12-17T00:00:17.000Z',
    });
    expect(parsed.data?.results[1].timings).toBeUndefined();
  });
});
