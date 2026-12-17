import { BRANDING_PROVIDER } from './branding';

export * from './branding';
export * from './llm';
export * from './oidc';
export * from './url';

export const ENABLE_BUSINESS_FEATURES = false;

/**
 * Whether Settings → Tools (per-user search provider / crawler ordering) is
 * exposed. The server still honors preferences already saved; this only
 * controls the entry. Distributions can turn it off while the feature is not
 * ready for their users.
 */
export const ENABLE_TOOL_CHANNEL_SETTINGS = true;

/**
 * Whether Settings → Service Model shows the context compression row. The slot
 * and its `SYSTEM_AGENT` default still apply when hidden; a distribution can
 * hide the row to keep that model an operator choice.
 */
export const ENABLE_CONTEXT_COMPRESSION_MODEL_SETTING = true;

/**
 * Master switch for the (now removed) conversational agent-onboarding flow.
 *
 * Soft-disabled: kept in the codebase but permanently off. No client code
 * reads this anymore now that the agent-onboarding flow has been deleted.
 */
export const AGENT_ONBOARDING_ENABLED = false;

/**
 * Prefix on every issued API key.
 *
 * Users see and paste this string, so on a white-label distribution it is the
 * most directly visible piece of vendor branding there is — it travels in
 * support tickets, `.env` files and screenshots long after the UI has been
 * rebranded.
 *
 * It is also load-bearing: `validateApiKeyFormat` is what the OpenAPI auth
 * middleware uses to tell an API key from an OIDC JWT, so generation and
 * validation must read the SAME constant or every key stops authenticating.
 *
 * Changing it does NOT migrate keys already in the database — those stop
 * matching the format check and are rejected as malformed. A distribution that
 * has issued keys should accept both spellings for a period instead.
 */
export const API_KEY_PREFIX = 'sk-lh-';

export const OFFICIAL_PROVIDER_DISABLE_ERROR = 'The official provider cannot be disabled.';

export const isOfficialProvider = (id: string) =>
  ENABLE_BUSINESS_FEATURES && id === BRANDING_PROVIDER;

/**
 * Whether a `(provider, model)` pair names a server-routed virtual image model that the
 * backend resolves dynamically rather than matching a concrete enabled model card upfront.
 */
export const isBusinessRoutedImageModel = (_params: {
  model?: string;
  provider?: string;
}): boolean => false;
