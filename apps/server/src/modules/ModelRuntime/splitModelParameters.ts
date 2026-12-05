/**
 * Split chat payload fields into what Langfuse accepts as `modelParameters` and what it
 * does not.
 *
 * `generation.modelParameters` is typed as a flat map of scalars. Langfuse validates the
 * ingestion payload against that schema and rejects the **whole batch** — HTTP 207/400 —
 * when a value is nested:
 *
 *   path: body.modelParameters.thinking
 *   expected string, received object
 *   path: body.modelParameters.thinking.budget_tokens
 *   expected string, received number
 *
 * LobeHub's payload carries nested-shaped options for several providers — `thinking` is
 * `{ type, budget_tokens, display }` and `text` is `{ verbosity }` — so spreading the
 * leftovers into `modelParameters` silently lost every trace from those chats.
 */
export type ScalarModelParameter = boolean | number | string;

const isScalarModelParameter = (value: unknown): value is ScalarModelParameter =>
  typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string';

export const splitModelParameters = (
  parameters: Record<string, unknown>,
): {
  /** Scalars Langfuse accepts as-is. */
  modelParameters: Record<string, ScalarModelParameter>;
  /** Nested objects, arrays and `null`, which belong in `metadata` instead. */
  structuredParameters: Record<string, unknown>;
} => {
  const modelParameters: Record<string, ScalarModelParameter> = {};
  const structuredParameters: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(parameters)) {
    // `undefined` is not a value the trace should carry at all.
    if (value === undefined) continue;

    // `null` stays structured: Langfuse rejects it as a model parameter too.
    if (isScalarModelParameter(value)) modelParameters[key] = value;
    else structuredParameters[key] = value;
  }

  return { modelParameters, structuredParameters };
};

/**
 * Build the two fields a Langfuse generation takes from the chat payload.
 *
 * Extracted from `createTraceOptions` so the payload that actually reaches Langfuse is
 * testable without constructing a trace client. Two rules live here:
 *
 * 1. `modelParameters` holds scalars only — see the note above for why a nested value
 *    costs the whole batch.
 * 2. Structured parameters sit under `metadata.requestParameters`, **not** spread into
 *    `metadata`. `onCompletion` writes its own `metadata.thinking` with the generated
 *    reasoning, and spreading would let that overwrite the request's `thinking` option on
 *    the same observation — the very value this split exists to preserve.
 */
export const buildGenerationTraceFields = (
  parameters: Record<string, unknown>,
  baseMetadata: Record<string, unknown>,
): {
  metadata: Record<string, unknown>;
  modelParameters: Record<string, ScalarModelParameter>;
} => {
  const { modelParameters, structuredParameters } = splitModelParameters(parameters);

  return {
    metadata: { ...baseMetadata, requestParameters: structuredParameters },
    modelParameters,
  };
};
