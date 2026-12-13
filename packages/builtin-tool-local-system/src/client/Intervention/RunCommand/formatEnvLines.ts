const SAFE_ENV_KEY = /^[A-Z_a-z]\w*$/;
const SAFE_ENV_VALUE = /^[\w%+,./:=@-]+$/;

/**
 * One `KEY=value` line per variable. Keys that are not plain identifiers and
 * values that are empty or contain spaces, quotes, newlines or other
 * shell-significant characters are JSON-quoted, so every character the command
 * will actually receive is visible and one entry cannot pose as several.
 */
export const formatEnvLines = (env: unknown): string | undefined => {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return;

  const entries = Object.entries(env as Record<string, unknown>);
  if (entries.length === 0) return;

  return entries
    .map(([key, value]) => {
      const text = (typeof value === 'string' ? value : JSON.stringify(value)) ?? '';
      const shownKey = SAFE_ENV_KEY.test(key) ? key : JSON.stringify(key);
      const shownValue = SAFE_ENV_VALUE.test(text) ? text : JSON.stringify(text);
      return `${shownKey}=${shownValue}`;
    })
    .join('\n');
};
