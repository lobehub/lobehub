const SAFE_ENV_KEY = /^[A-Z_a-z]\w*$/;
const SAFE_ENV_VALUE = /^[\w%+,./:=@-]+$/;

/**
 * Characters that render invisibly or change how the surrounding text is laid
 * out: controls, format characters (bidi overrides, zero-width joiners), line /
 * paragraph separators and every space other than U+0020. `JSON.stringify`
 * only escapes C0 controls, so these are escaped explicitly.
 */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/gu;

const escapeHidden = (char: string): string =>
  char === ' '
    ? char
    : [...char]
        .map((c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`)
        .join('');

const quote = (text: string): string => JSON.stringify(text).replaceAll(HIDDEN_CHARS, escapeHidden);

/**
 * One `KEY=value` line per variable. Keys that are not plain identifiers and
 * values that are empty or contain spaces, quotes, newlines or other
 * shell-significant characters are JSON-quoted (with invisible and bidi
 * characters escaped as `\u{XXXX}`), so every character the command will
 * actually receive is visible and one entry cannot pose as several.
 */
export const formatEnvLines = (env: unknown): string | undefined => {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return;

  const entries = Object.entries(env as Record<string, unknown>);
  if (entries.length === 0) return;

  return entries
    .map(([key, value]) => {
      const text = (typeof value === 'string' ? value : JSON.stringify(value)) ?? '';
      const shownKey = SAFE_ENV_KEY.test(key) ? key : quote(key);
      const shownValue = SAFE_ENV_VALUE.test(text) ? text : quote(text);
      return `${shownKey}=${shownValue}`;
    })
    .join('\n');
};
