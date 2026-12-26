import { getBrowser, getPlatform } from '@/utils/platform';

/** WebAuthn is missing from old browsers and from pages served over plain HTTP. */
export const isPasskeySupported = () =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function';

/** Names a passkey after where it was created, e.g. "Chrome · macOS", so several stay tellable. */
export const getDefaultPasskeyName = () =>
  [getBrowser(), getPlatform()?.replace(/^Mac OS$/, 'macOS')].filter(Boolean).join(' · ');

/**
 * Codes the Better Auth client reports when the browser prompt ended without a passkey. Browsers
 * deliberately do not say whether the person cancelled, timed out, or had no matching passkey.
 */
const PROMPT_ENDED_CODES = new Set([
  'AUTH_CANCELLED',
  'ERROR_CEREMONY_ABORTED',
  'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
]);

export const isPasskeyPromptEnded = (code?: string) => !!code && PROMPT_ENDED_CODES.has(code);

/** The authenticator already holds a passkey of this account for the same domain. */
export const PASSKEY_ALREADY_REGISTERED_CODE = 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED';

/** Adding a passkey needs a sign-in from the last day; older sessions get this code. */
export const SESSION_NOT_FRESH_CODE = 'SESSION_NOT_FRESH';
