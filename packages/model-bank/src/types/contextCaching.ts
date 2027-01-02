// Bedrock can reject an explicit TTL on models that support only the default duration.
// https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
// The Sonnet 4.5 model card also confirms 1h support.
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-4-5.html
export const BEDROCK_ONE_HOUR_CACHE_MODELS: ReadonlySet<string> = new Set([
  'anthropic.claude-fable-5',
  'anthropic.claude-fable-5-1',
  'anthropic.claude-fable-5-2',
  'anthropic.claude-haiku-4-5-20251001-v1:0',
  'anthropic.claude-haiku-5-5',
  'anthropic.claude-mythos-5',
  'anthropic.claude-mythos-5-1',
  'anthropic.claude-mythos-5-2',
  'anthropic.claude-opus-4-5-20251101-v1:0',
  'anthropic.claude-opus-4-6-v1',
  'anthropic.claude-opus-4-7',
  'anthropic.claude-opus-4-8',
  'anthropic.claude-opus-5',
  'anthropic.claude-opus-5-5',
  'anthropic.claude-opus-5-6',
  'anthropic.claude-sonnet-4-5-20250929-v1:0',
  'anthropic.claude-sonnet-4-6',
  'anthropic.claude-sonnet-5',
  'anthropic.claude-sonnet-5-5',
  'anthropic.claude-sonnet-5-6',
]);

/** Match a foundation model ID, optionally prefixed by a cross-region inference profile. */
export const supportsBedrockOneHourCache = (model: string): boolean =>
  BEDROCK_ONE_HOUR_CACHE_MODELS.has(model.replace(/^(?:global|us|eu|apac|au|jp|ca|in)\./, ''));
