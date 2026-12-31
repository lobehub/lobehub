import type OpenAI from 'openai';

import type { ChatCompletionTool, ChatStreamPayload } from '../../../types';

/**
 * JSON Schema keywords outside the subset OpenAI's strict function-calling mode supports.
 * Strict mode cannot enforce a schema that uses one, so such a tool only ever runs
 * non-strict.
 */
const STRICT_UNSUPPORTED_KEYWORDS = [
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'uniqueItems',
] as const;

/** Keywords whose value is a map from names to subschemas. */
const SUBSCHEMA_MAP_KEYWORDS = [
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
  'properties',
] as const;

/** Keywords whose value is a subschema or a list of subschemas. */
const SUBSCHEMA_KEYWORDS = [
  'additionalItems',
  'additionalProperties',
  'allOf',
  'anyOf',
  'contains',
  'else',
  'if',
  'items',
  'not',
  'oneOf',
  'prefixItems',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
] as const;

/**
 * Whether strict mode would change what an object schema accepts. It makes every property
 * required and allows no property that is not listed, so an optional argument has to be
 * sent, and a free-form object can only be empty.
 */
const isTightenedByStrictMode = ({
  additionalProperties,
  properties,
  required,
  type,
}: Record<string, unknown>): boolean => {
  if (additionalProperties !== undefined && additionalProperties !== false) return true;
  if (!properties || typeof properties !== 'object')
    return type === 'object' || (Array.isArray(type) && type.includes('object'));

  const requiredNames: unknown[] = Array.isArray(required) ? required : [];
  return Object.keys(properties).some((name) => !requiredNames.includes(name));
};

/**
 * Whether strict mode cannot express a schema as written, anywhere a subschema can sit:
 * it uses an unsupported keyword, or {@link isTightenedByStrictMode}. Only schema positions
 * are visited: a property that happens to be named `not`, or an `enum` / `const` /
 * `default` value shaped like a schema, is data.
 */
const breaksStrictMode = (schema: unknown): boolean => {
  if (Array.isArray(schema)) return schema.some(breaksStrictMode);
  if (!schema || typeof schema !== 'object') return false;

  const node = schema as Record<string, unknown>;
  if (STRICT_UNSUPPORTED_KEYWORDS.some((keyword) => keyword in node)) return true;
  if (isTightenedByStrictMode(node)) return true;

  for (const keyword of SUBSCHEMA_MAP_KEYWORDS) {
    const map = node[keyword];
    if (
      map &&
      typeof map === 'object' &&
      !Array.isArray(map) &&
      Object.values(map).some(breaksStrictMode)
    )
      return true;
  }

  return SUBSCHEMA_KEYWORDS.some((keyword) => breaksStrictMode(node[keyword]));
};

/**
 * Whether a tool's `parameters` schema is one strict mode cannot express. Besides what
 * {@link breaksStrictMode} finds anywhere in the schema, strict mode requires an object root, so a root
 * `anyOf` (a common discriminated-union shape) is unsupported too; `anyOf` below the root
 * is fine.
 */
const isStrictUnsupportedParameters = (parameters: unknown): boolean =>
  (!!parameters &&
    typeof parameters === 'object' &&
    !Array.isArray(parameters) &&
    'anyOf' in parameters) ||
  breaksStrictMode(parameters);

/**
 * Convert a Chat Completions function tool into a Responses function tool.
 *
 * Every place a Responses request declares a function tool goes through here: the
 * top-level `tools` list, a historical `additional_tools` / `tool_search_output` item
 * (`buildAnchoredToolItems`), and the ChatGPT Responses Lite leading item. A tool is
 * therefore serialized identically wherever it is declared, and moving between the
 * top-level list and an anchor never changes its definition.
 *
 * Responses function tools are strict unless `strict` says otherwise. When `strict` is
 * omitted, the top-level list quietly falls back to non-strict for a schema strict mode
 * cannot express, but an `additional_tools` item rejects the whole request instead
 * (`400 invalid_json_schema: oneOf constraints are not supported`, or
 * `Unimplemented keys: ["uniqueItems"]`) — and since the item is
 * replayed with the history, every later turn of the conversation fails. Such a tool is
 * declared `strict: false` explicitly, the way Codex declares all of its tools: it was
 * already running non-strict at the top level, so only the item's validation changes.
 *
 * A schema strict mode can only take by tightening it is declared `strict: false` too.
 * With `strict` omitted, OpenAI rewrites it: optional properties become required, so the
 * model has to invent a value for each. Channel `postMessage` refuses `progress` next to
 * `channelId`, and GPT could not leave it out.
 * Schemas strict mode can express as written keep their exact previous serialization, and a
 * `strict` the caller set is kept as is.
 */
export const convertChatCompletionToolToResponseTool = (
  tool: ChatCompletionTool,
): OpenAI.Responses.Tool => {
  // Native tools such as `{ type: 'web_search' }` come through here too, without `function`.
  const fn = tool.function as
    (ChatCompletionTool['function'] & { strict?: boolean | null }) | undefined;
  const declareNonStrict =
    (fn?.strict === undefined || fn.strict === null) &&
    isStrictUnsupportedParameters(fn?.parameters);

  return {
    type: tool.type,
    ...tool.function,
    ...(declareNonStrict && { strict: false }),
  } as OpenAI.Responses.Tool;
};

/** Remove Chat Completions-only fields before sending a Responses request. */
export const stripChatCompletionParameters = (payload: Partial<ChatStreamPayload>) => {
  const {
    apiMode: _apiMode,
    frequency_penalty: _frequency,
    presence_penalty: _presence,
    dropMismatchedThinking: _dropMismatched,
    preserveThinking: _thinking,
    ...rest
  } = payload;
  return rest;
};
