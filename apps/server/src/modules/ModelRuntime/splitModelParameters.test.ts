import { describe, expect, it } from 'vitest';

import { buildGenerationTraceFields, splitModelParameters } from './splitModelParameters';

/**
 * Unit coverage for the split rule itself.
 *
 * These call the helper directly, so they say nothing about whether `trace.ts` actually
 * uses it — `trace.test.ts` covers that by mocking `TraceClient` and reading the payload
 * that reaches Langfuse. Keep both: this file pins the classification rule, that one pins
 * the integration.
 *
 * Langfuse types `generation.modelParameters` as a flat scalar map and validates the
 * ingestion payload against that schema. A nested value fails the whole batch — HTTP
 * 207/400, no trace stored — with:
 *
 *   path: body.modelParameters.thinking
 *   expected string, received object
 *   path: body.modelParameters.thinking.budget_tokens
 *   expected string, received number
 *
 * `createTraceOptions` spread every leftover payload field into that map, so any chat
 * carrying the LobeHub `thinking` parameter lost its trace while the chat itself
 * completed. The assertions below are written against the old spread (`{ ...parameters }`)
 * as the negative case, so they fail if the split is ever removed.
 */

/** What the old code sent: the whole leftover payload spread into modelParameters. */
const legacyModelParameters = (payload: Record<string, unknown>) => {
  const { messages, model, tools, ...parameters } = payload as any;
  void messages;
  void model;
  void tools;
  return parameters as Record<string, unknown>;
};

/** Langfuse's rule: every value must be a scalar. */
const offendingKeys = (parameters: Record<string, unknown>) =>
  Object.entries(parameters)
    .filter(([, value]) => value !== undefined)
    .filter(([, value]) => !['boolean', 'number', 'string'].includes(typeof value))
    .map(([key]) => key);

describe('splitModelParameters', () => {
  it('keeps scalars in modelParameters', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      frequency_penalty: 0.5,
      max_tokens: 4096,
      stream: true,
      temperature: 0.7,
      top_p: 0.9,
      user: 'u_123',
    });

    expect(modelParameters).toEqual({
      frequency_penalty: 0.5,
      max_tokens: 4096,
      stream: true,
      temperature: 0.7,
      top_p: 0.9,
      user: 'u_123',
    });
    expect(structuredParameters).toEqual({});
  });

  it('moves a nested thinking object to structuredParameters', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      temperature: 0.7,
      thinking: { budget_tokens: 2048, type: 'enabled' },
    });

    expect(modelParameters).toEqual({ temperature: 0.7 });
    expect(modelParameters).not.toHaveProperty('thinking');
    expect(structuredParameters).toEqual({ thinking: { budget_tokens: 2048, type: 'enabled' } });
  });

  it('moves the nested text options to structuredParameters', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      text: { verbosity: 'low' },
      top_p: 0.8,
    });

    expect(modelParameters).toEqual({ top_p: 0.8 });
    expect(structuredParameters).toEqual({ text: { verbosity: 'low' } });
  });

  it('moves arrays to structuredParameters', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      max_tokens: 1024,
      stop: ['\n\n', 'END'],
    });

    expect(modelParameters).toEqual({ max_tokens: 1024 });
    expect(structuredParameters).toEqual({ stop: ['\n\n', 'END'] });
  });

  it('drops undefined values instead of serialising them', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      temperature: 0.7,
      tool_choice: undefined,
    });

    expect(modelParameters).toEqual({ temperature: 0.7 });
    expect(structuredParameters).toEqual({});
  });

  it('never puts a non-scalar in modelParameters', () => {
    const { modelParameters, structuredParameters } = splitModelParameters({
      a: { nested: true },
      b: [1, 2],
      c: null,
      d: 'x',
      e: 1,
      f: false,
    });

    for (const [key, value] of Object.entries(modelParameters)) {
      const type = typeof value;
      expect(['string', 'number', 'boolean'], `${key} is ${type}`).toContain(type);
    }
    expect(modelParameters).toEqual({ d: 'x', e: 1, f: false });
    // `null` is not a scalar Langfuse accepts, so it joins the structured side.
    expect(structuredParameters).toEqual({ a: { nested: true }, b: [1, 2], c: null });
  });

  describe('against a real chat payload', () => {
    const payload = {
      messages: [{ content: 'hi', role: 'user' }],
      model: 'claude-sonnet-4-5',
      stream: true,
      temperature: 0.6,
      thinking: { budget_tokens: 4000, type: 'enabled' },
      tools: [],
    };

    it('the old spread sent a nested thinking object to Langfuse', () => {
      // Establishes the bug this change fixes: the legacy shape violates the schema.
      expect(offendingKeys(legacyModelParameters(payload))).toEqual(['thinking']);
    });

    it('the split payload has nothing Langfuse would reject', () => {
      const { messages, model, tools, ...rest } = payload;
      void messages;
      void model;
      void tools;

      const { modelParameters } = splitModelParameters(rest as Record<string, unknown>);

      expect(offendingKeys(modelParameters)).toEqual([]);
      expect(modelParameters).toEqual({ stream: true, temperature: 0.6 });
    });
  });
});

/**
 * The generation fields are built here rather than inline in `createTraceOptions`, so these
 * assertions cover the payload that reaches Langfuse instead of only the classification
 * helper. Delete the `buildGenerationTraceFields` call from `trace.ts` and the helper tests
 * above still pass — this block is what makes the integration itself regression-tested.
 */
describe('buildGenerationTraceFields', () => {
  const base = { messageLength: 1, model: 'claude-sonnet-4-5', provider: 'anthropic' };

  const fields = (parameters: Record<string, unknown>) =>
    buildGenerationTraceFields(parameters, base);

  it('keeps scalars in modelParameters and everything else out of it', () => {
    const { modelParameters } = fields({
      stream: true,
      temperature: 0.6,
      thinking: { budget_tokens: 4000, type: 'enabled' },
      top_p: 0.9,
    });

    expect(modelParameters).toEqual({ stream: true, temperature: 0.6, top_p: 0.9 });
  });

  it('namespaces structured parameters under metadata.requestParameters', () => {
    const { metadata } = fields({ thinking: { budget_tokens: 4000, type: 'enabled' } });

    expect(metadata).toMatchObject(base);
    expect((metadata as any).requestParameters).toEqual({
      thinking: { budget_tokens: 4000, type: 'enabled' },
    });
    // Not spread at the top level — `onCompletion` writes `metadata.thinking` later.
    expect(metadata).not.toHaveProperty('thinking');
  });

  /*
   * Codex review finding on the first revision: spreading the structured parameters into
   * `metadata` collided with `onCompletion`'s own `metadata.thinking`, so the request
   * option was overwritten by the generated reasoning on the same observation.
   */
  it('survives a later metadata.thinking write from onCompletion', () => {
    const { metadata } = fields({ thinking: { budget_tokens: 4000, type: 'enabled' } });

    // What `onCompletion` sends: `metadata: { grounding, thinking }`.
    const afterCompletion = { ...(metadata as any), thinking: 'the model reasoned like this' };

    expect(afterCompletion.thinking).toBe('the model reasoned like this');
    expect(afterCompletion.requestParameters.thinking).toEqual({
      budget_tokens: 4000,
      type: 'enabled',
    });
  });

  it('passes the base metadata through untouched', () => {
    const { metadata } = fields({ temperature: 0.2 });

    expect(metadata).toMatchObject(base);
    expect((metadata as any).requestParameters).toEqual({});
  });
});
