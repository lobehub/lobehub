export interface ParsedQwenModelId {
  family: string;
  majorVersion?: number;
  minorVersion?: number;
  normalizedModelId: string;
}

/**
 * Versioned commercial ids like `qwen3.8-max-preview`, `qwen3-vl-plus`.
 * The family must start with a letter, so open-source size segments
 * (`qwen3-235b-...`) intentionally do not parse as a family.
 */
const QWEN_VERSIONED_PATTERN = /^qwen(\d+)(?:\.(\d+))?-([a-z][a-z0-9]*)(?:\b|[-.:])/;

/** Version-less commercial ids like `qwen-max`, `qwen-plus-latest`. */
const QWEN_FAMILY_ONLY_PATTERN = /^qwen-([a-z][a-z0-9]*)(?:\b|[-.:])/;

export const parseQwenModelId = (model: string): ParsedQwenModelId | undefined => {
  const normalizedModelId = model.trim().toLowerCase();
  if (!normalizedModelId) return;

  const versionedMatch = QWEN_VERSIONED_PATTERN.exec(normalizedModelId);
  if (versionedMatch) {
    const [, majorVersion, minorVersion, family] = versionedMatch;

    return {
      family,
      majorVersion: Number(majorVersion),
      normalizedModelId,
      ...(minorVersion !== undefined && { minorVersion: Number(minorVersion) }),
    };
  }

  const familyOnlyMatch = QWEN_FAMILY_ONLY_PATTERN.exec(normalizedModelId);
  if (familyOnlyMatch) {
    const [, family] = familyOnlyMatch;

    return { family, normalizedModelId };
  }
};

/**
 * Whether the model only runs in thinking mode. DashScope rejects
 * `enable_thinking: false` for these models with 400
 * "The value of the enable_thinking parameter is restricted to True",
 * so a disabled `thinking` preference must never be forwarded.
 *
 * Qwen3.8 Max (GA and preview) is hybrid thinking: `enable_thinking` may be
 * false, and `reasoning_effort: 'none'` maps to disabled thinking.
 * See https://help.aliyun.com/zh/model-studio/deep-thinking
 *
 * Keep the gate for newer max versions until they are confirmed hybrid.
 */
export const isThinkingForcedQwenModel = (model: string): boolean => {
  const parsed = parseQwenModelId(model);
  if (!parsed || parsed.family !== 'max' || parsed.majorVersion === undefined) return false;

  // 3.8 Max is hybrid — never force enable_thinking.
  if (parsed.majorVersion === 3 && (parsed.minorVersion ?? 0) === 8) return false;

  if (parsed.majorVersion > 3) return true;

  return parsed.majorVersion === 3 && (parsed.minorVersion ?? 0) > 8;
};

/** Model families DashScope serves without documenting `preserve_thinking` for them. */
const NO_PRESERVE_THINKING_FAMILY = /^(?:deepseek|glm|minimax|qvq|qwq|qwen-)/;

/**
 * Whether to send DashScope's `preserve_thinking`: documented for Qwen 3.6+ and
 * Kimi K2.6+. An id that names no known family is a deployment alias, so it
 * keeps the user's choice.
 * See https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
 */
export const supportsPreserveThinkingParam = (model: string): boolean => {
  const id = model.trim().toLowerCase().split('/').at(-1) ?? '';
  const version = /^(qwen|kimi-k)(\d+)(?:\.(\d+))?/.exec(id);
  if (version) {
    const [, family, major, minor] = version;
    const since = family === 'qwen' ? 3 : 2;
    return Number(major) > since || (Number(major) === since && Number(minor ?? 0) >= 6);
  }

  return !NO_PRESERVE_THINKING_FAMILY.test(id);
};
