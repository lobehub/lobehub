/**
 * Whether a provider card renders the provider's own icon and name instead of
 * the combined vendor wordmark.
 *
 * ChatGPT is an OpenAI subscription, so its icon config points at the OpenAI
 * mark — `ProviderCombine` renders the OpenAI wordmark and the card reads as a
 * duplicate of the OpenAI one right beside it. Name these providers after the
 * plan instead, the way the detail page header does. Doubao Speech borrows the
 * Doubao mark, whose wordmark reads 豆包大模型 (the Ark models), so it is named
 * too.
 */
export const sharesVendorMark = (id: string): boolean => id === 'chatgpt' || id === 'doubaospeech';

/**
 * A provider that ships its own logo (every custom provider, and a builtin one
 * whose vendor has no mark in `@lobehub/icons`) gets its icon and its name
 * rendered side by side. Everything else keeps the combined vendor wordmark.
 * Without this, a builtin provider missing from `@lobehub/icons` fell back to a
 * grey placeholder glyph and no name at all, while the provider menu beside it
 * read "Tellhow AI".
 */
export const showsOwnTitle = (id: string, source: string, logo?: string): boolean =>
  Boolean(logo) || source !== 'builtin' || sharesVendorMark(id);
