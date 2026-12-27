/** Whether an id names a Claude model. Relays prefix it freely (`aws-claude-…`), so any mention counts. */
export const isClaudeModel = (model: string): boolean => /claude/i.test(model);

export type ClaudeModelIdSource = 'anthropic' | 'bedrock' | 'openRouter';
export type ClaudeModelVersionSeparator = '-' | '.';

export interface ParsedClaudeModelId {
  family: string;
  majorVersion: number;
  minorSeparator?: ClaudeModelVersionSeparator;
  minorVersion?: number;
  normalizedModelId: string;
  source: ClaudeModelIdSource;
}

interface ExtractedClaudeModelId {
  normalizedModelId: string;
  source: ClaudeModelIdSource;
}

const CLAUDE_FAMILY_FIRST_PATTERN = /^claude-([a-z][a-z0-9]*)-(\d+)(?:([-.])(\d+))?(?:\b|[-.:])/;
const CLAUDE_VERSION_FIRST_PATTERN = /^claude-(\d+)(?:([-.])(\d+))?-([a-z][a-z0-9]*)(?:\b|[-.:])/;

const extractClaudeModelId = (model: string): ExtractedClaudeModelId | undefined => {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return;

  if (normalized.startsWith('anthropic/')) {
    return { normalizedModelId: normalized.slice('anthropic/'.length), source: 'openRouter' };
  }

  const bedrockPrefixIndex = normalized.lastIndexOf('anthropic.');
  if (bedrockPrefixIndex >= 0) {
    return {
      normalizedModelId: normalized.slice(bedrockPrefixIndex + 'anthropic.'.length),
      source: 'bedrock',
    };
  }

  if (normalized.startsWith('claude-')) {
    return { normalizedModelId: normalized, source: 'anthropic' };
  }
};

const parseMinorVersion = (
  value: string | undefined,
  separator: string | undefined,
): Pick<ParsedClaudeModelId, 'minorSeparator' | 'minorVersion'> => {
  if (!value || !separator || !/^\d{1,2}$/.test(value)) return {};

  return {
    minorSeparator: separator as ClaudeModelVersionSeparator,
    minorVersion: Number(value),
  };
};

export const parseClaudeModelId = (model: string): ParsedClaudeModelId | undefined => {
  const extracted = extractClaudeModelId(model);
  if (!extracted) return;

  const familyFirstMatch = CLAUDE_FAMILY_FIRST_PATTERN.exec(extracted.normalizedModelId);
  if (familyFirstMatch) {
    const [, family, majorVersion, minorSeparator, minorVersion] = familyFirstMatch;

    return {
      family,
      majorVersion: Number(majorVersion),
      normalizedModelId: extracted.normalizedModelId,
      source: extracted.source,
      ...parseMinorVersion(minorVersion, minorSeparator),
    };
  }

  const versionFirstMatch = CLAUDE_VERSION_FIRST_PATTERN.exec(extracted.normalizedModelId);
  if (versionFirstMatch) {
    const [, majorVersion, minorSeparator, minorVersion, family] = versionFirstMatch;

    return {
      family,
      majorVersion: Number(majorVersion),
      normalizedModelId: extracted.normalizedModelId,
      source: extracted.source,
      ...parseMinorVersion(minorVersion, minorSeparator),
    };
  }
};

/**
 * The id from `claude-` on, for relays that put their own prefix first (`aws-claude-…`), which
 * `parseClaudeModelId` does not read. Everything about replayed thinking goes through this, so a
 * renamed model is recognized when its reply is stored, replayed and checked, or in none of them.
 */
export const withoutClaudeIdPrefix = (model: string): string =>
  model.slice(Math.max(0, model.toLowerCase().indexOf('claude-')));

const hasMinorVersionAtLeast = (parsed: ParsedClaudeModelId, minorVersion: number): boolean =>
  parsed.minorVersion !== undefined && parsed.minorVersion >= minorVersion;

const isClaudeFamily = (parsed: ParsedClaudeModelId, families: readonly string[]): boolean =>
  families.includes(parsed.family);

// By-value definitions require inline-tools-2026-09-15. Keep unverified model aliases on the normal path.
// https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages
const inlineToolModels = new Set([
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-sonnet-5-5',
  'claude-sonnet-5-6',
  'claude-haiku-5-5',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
  'claude-mythos-5',
  'claude-mythos-5-1',
  'claude-mythos-5-2',
]);

/**
 * Matches on the parsed family and version rather than the raw id, so a relay's own
 * naming still resolves to the model it serves: a namespace the parser does not know
 * (`<relay>/claude-opus-4-8`) or a trailing backend tag (`anthropic/claude-opus-4-8-aws`).
 * The route still opts in explicitly through the inline-tools beta header, which is the
 * operator's statement that this relay accepts the blocks. Bedrock ids stay excluded.
 */
export const supportsClaudeInlineToolChanges = (model: string): boolean => {
  const parsed =
    parseClaudeModelId(model) ?? parseClaudeModelId(model.trim().split('/').at(-1) ?? '');
  if (!parsed || parsed.source === 'bedrock') return false;

  const version =
    parsed.minorVersion === undefined
      ? `${parsed.majorVersion}`
      : `${parsed.majorVersion}-${parsed.minorVersion}`;
  return inlineToolModels.has(`claude-${parsed.family}-${version}`);
};

export const isContextCachingModel = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;

  if (parsed.majorVersion >= 5) return true;

  if (parsed.majorVersion === 4) {
    return (
      isClaudeFamily(parsed, ['opus', 'sonnet']) ||
      (parsed.family === 'haiku' && hasMinorVersionAtLeast(parsed, 5))
    );
  }

  if (parsed.majorVersion === 3) {
    return (
      (parsed.family === 'sonnet' && hasMinorVersionAtLeast(parsed, 7)) ||
      (isClaudeFamily(parsed, ['sonnet', 'haiku']) && parsed.minorVersion === 5)
    );
  }

  return false;
};

export const isThinkingWithToolClaudeModel = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;

  if (parsed.majorVersion >= 5) return true;

  if (parsed.majorVersion === 4) {
    return (
      isClaudeFamily(parsed, ['opus', 'sonnet']) ||
      (parsed.family === 'haiku' && hasMinorVersionAtLeast(parsed, 5))
    );
  }

  return (
    parsed.majorVersion === 3 && parsed.family === 'sonnet' && hasMinorVersionAtLeast(parsed, 7)
  );
};

/**
 * Claude 5 and later think by default — omitting `thinking` runs adaptive, whereas on
 * Opus 4.8 / 4.7 omitting it meant no thinking. Callers mirror this in the UI so a fresh
 * config doesn't silently disable thinking on models that ship it on.
 * @see https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking
 */
export const isAdaptiveThinkingDefaultOnModel = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  return !!parsed && parsed.majorVersion >= 5;
};

/**
 * Claude Opus 5.5 / Sonnet 5.5 and later carry the Fable 5.1 contract: thinking is always on
 * and forced tool use is rejected. Opus 5 / Sonnet 5 still accept both.
 * @see https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5#breaking-changes
 * @see https://claude.dev/blog/building-with-claude-sonnet-5-5/#migrating-from-sonnet-5
 */
const isClaude55OrLater = (parsed: ParsedClaudeModelId): boolean =>
  isClaudeFamily(parsed, ['opus', 'sonnet']) &&
  (parsed.majorVersion > 5 || (parsed.majorVersion === 5 && hasMinorVersionAtLeast(parsed, 5)));

/**
 * Thinking cannot be turned off on these models — `thinking: {type: 'disabled'}` returns a 400.
 * Callers should omit the thinking config instead; `display` is the way to hide reasoning text.
 * @see https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting#supported-models
 */
export const isAlwaysThinkingClaudeModel = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;

  // Claude Fable 5 and Claude Mythos 5 (and Claude Mythos Preview) always think.
  if (isClaudeFamily(parsed, ['fable', 'mythos']) && parsed.majorVersion >= 5) return true;

  return isClaude55OrLater(parsed);
};

/**
 * Claude 5 and later, and Opus 4.7 / 4.8: the models that changed the thinking contract. Opus 4.6,
 * Sonnet 4.6 and earlier keep the old one.
 */
const isClaudeOpus47OrLater = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;

  if (parsed.majorVersion >= 5) return true;

  return parsed.family === 'opus' && parsed.majorVersion === 4 && hasMinorVersionAtLeast(parsed, 7);
};

/**
 * A manual budget — `thinking: {type: 'enabled', budget_tokens}` — returns a 400 on these models.
 * `{type: 'adaptive'}` is their only way to turn thinking on.
 * @see https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting#supported-models
 */
export const rejectsManualThinkingBudget = isClaudeOpus47OrLater;

/**
 * `thinking.display` defaults to `omitted` on these models, so reasoning comes back as thinking
 * blocks with an empty `thinking` field (streaming emits no `thinking_delta`). Anything that
 * surfaces reasoning to users has to opt into `display: 'summarized'` explicitly.
 * @see https://platform.claude.com/docs/en/build-with-claude/thinking#controlling-thinking-display
 */
export const isThinkingDisplayOmittedByDefaultModel = isClaudeOpus47OrLater;

const CLAUDE_COMMON_EFFORT_LEVELS = new Set(['low', 'medium', 'high']);
const CLAUDE_5_EFFORT_FAMILIES = ['fable', 'mythos', 'opus', 'sonnet'] as const;
const EFFORTS_INCOMPATIBLE_WITH_DISABLED_THINKING = new Set(['xhigh', 'max']);

/**
 * Whether an Anthropic model accepts an `output_config.effort` level.
 * Unsupported routed values are omitted rather than allowing the provider to reject the request.
 * @see https://platform.claude.com/docs/en/build-with-claude/effort
 */
export const supportsClaudeEffortLevel = (
  model: string,
  effort: string | undefined,
): effort is 'high' | 'low' | 'max' | 'medium' | 'xhigh' => {
  if (!effort) return false;

  const normalizedModelId = model
    .trim()
    .toLowerCase()
    .replace(/^anthropic\//, '');
  if (normalizedModelId === 'claude-mythos-preview') {
    return CLAUDE_COMMON_EFFORT_LEVELS.has(effort) || effort === 'max';
  }

  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;

  const isSupportedModel =
    (parsed.majorVersion === 5 &&
      (isClaudeFamily(parsed, CLAUDE_5_EFFORT_FAMILIES) ||
        // Haiku 5.5 is the first Haiku with effort, and it supports all five levels.
        (parsed.family === 'haiku' && hasMinorVersionAtLeast(parsed, 5)))) ||
    (parsed.majorVersion === 4 &&
      ((parsed.family === 'opus' &&
        parsed.minorVersion !== undefined &&
        parsed.minorVersion >= 5 &&
        parsed.minorVersion <= 8) ||
        (parsed.family === 'sonnet' && parsed.minorVersion === 6)));
  if (!isSupportedModel) return false;

  if (CLAUDE_COMMON_EFFORT_LEVELS.has(effort)) return true;
  if (effort === 'max') {
    return !(parsed.majorVersion === 4 && parsed.family === 'opus' && parsed.minorVersion === 5);
  }
  if (effort !== 'xhigh') return false;

  return (
    parsed.majorVersion === 5 ||
    (parsed.family === 'opus' && parsed.majorVersion === 4 && (parsed.minorVersion ?? 0) >= 7)
  );
};

const ANTHROPIC_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

type AnthropicEffort = 'high' | 'low' | 'max' | 'medium' | 'xhigh';

/**
 * The `output_config.effort` to send for a request: an explicit `effort` wins, otherwise
 * the unified `reasoning_effort`. Claude models only take levels they support. Other
 * models served through an Anthropic-compatible endpoint (MiniMax behind the LobeHub
 * router) forward any Anthropic level — their model card already bounds the value.
 */
export const resolveAnthropicEffort = (
  model: string,
  effort: string | undefined,
  reasoningEffort: string | undefined,
): AnthropicEffort | undefined => {
  if (effort) return effort as AnthropicEffort;
  if (!reasoningEffort) return;

  if (parseClaudeModelId(model)) {
    return supportsClaudeEffortLevel(model, reasoningEffort) ? reasoningEffort : undefined;
  }

  return ANTHROPIC_EFFORT_LEVELS.has(reasoningEffort)
    ? (reasoningEffort as AnthropicEffort)
    : undefined;
};

/**
 * Claude Fable 5.1 / Mythos 5.1 / Opus 5.5 / Sonnet 5.5 reject forced tool use. `tool_choice` of
 * type `any` or `tool` returns a 400; keep `auto` (or `none`) and use `strict: true` for schema
 * enforcement instead. Fable 5 / Mythos 5 / Opus 5 / Sonnet 5 still accept forced choice.
 * @see https://platform.claude.com/docs/en/models/fable-5-1/whats-new-fable-5-1#forced-tool-use-is-not-supported
 * @see https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5#forced-tool-use-is-not-supported
 */
export const rejectsForcedToolChoice = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;
  if (isClaude55OrLater(parsed)) return true;
  if (!isClaudeFamily(parsed, ['fable', 'mythos'])) return false;
  if (parsed.majorVersion > 5) return true;

  return parsed.majorVersion === 5 && hasMinorVersionAtLeast(parsed, 1);
};

/**
 * Claude Opus 5 and later reject `thinking: {type: 'disabled'}` combined with effort `xhigh` or
 * `max`. Every lower effort level stays valid alongside disabled thinking, so callers should drop
 * `effort` only for this specific pairing.
 * @see https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting#supported-models
 */
export const rejectsDisabledThinkingAtEffort = (model: string, effort: string): boolean => {
  const parsed = parseClaudeModelId(model);

  return (
    !!parsed && parsed.majorVersion >= 5 && EFFORTS_INCOMPATIBLE_WITH_DISABLED_THINKING.has(effort)
  );
};

export const hasTemperatureTopPConflict = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  return !!parsed && parsed.majorVersion >= 4;
};

export const shouldOmitSamplingParams = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed) return false;
  if (parsed.majorVersion >= 5) return true;
  if (parsed.family !== 'opus' || parsed.majorVersion !== 4) return false;
  if (parsed.minorVersion !== 7 && parsed.minorVersion !== 8) return false;

  return parsed.source !== 'openRouter' || parsed.minorSeparator === '.';
};

/**
 * Anthropic dropped assistant prefill on "Claude 4.6 and later models" — any family,
 * with no upper minor bound — and every Claude 5 model. Requests ending with an
 * assistant turn return a 400 on these models.
 * @see https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prefill-claudes-response
 */
export const shouldDropUnsupportedClaudeAssistantPrefill = (model: string): boolean => {
  const parsed = parseClaudeModelId(model);
  if (!parsed || parsed.source === 'openRouter') return false;
  if (parsed.majorVersion >= 5) return true;

  return parsed.majorVersion === 4 && hasMinorVersionAtLeast(parsed, 6);
};

/**
 * Models that check whether a replayed thinking block still matches the
 * conversation before it: Opus, Sonnet and Haiku 5.5+, Fable and Mythos 5.1+.
 * @see https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */
export const isPrefixCheckedClaudeModel = (model: string): boolean => {
  const parsed = parseClaudeModelId(withoutClaudeIdPrefix(model));
  if (!parsed) return false;

  const since = isClaudeFamily(parsed, ['fable', 'mythos']) ? 1 : 5;
  return (
    parsed.majorVersion > 5 || (parsed.majorVersion === 5 && (parsed.minorVersion ?? 0) >= since)
  );
};
