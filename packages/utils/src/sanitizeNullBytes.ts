/** A real U+0000 character. Built at runtime so no source file carries one. */
const NUL = String.fromCodePoint(0);

/**
 * A NUL immediately followed by two hex digits is a double-decoding artifact:
 * an `é` that round-tripped as NUL + `e9` instead of `é`. Fold those back into
 * the character they meant.
 */
const CORRUPTED_ESCAPE = new RegExp(`${NUL}([0-9a-f]{2})`, 'gi');

/**
 * Half of a UTF-16 surrogate pair, e.g. an emoji cut by `slice`. With the `u`
 * flag a complete pair matches as one code point outside this range.
 */
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;

const stripString = (value: string): string =>
  (value.includes(NUL) ? value.replaceAll(NUL, '') : value).replaceAll(LONE_SURROGATE, '\uFFFD');

const sanitizeString = (value: string): string =>
  stripString(
    value.includes(NUL)
      ? value.replaceAll(CORRUPTED_ESCAPE, (_match, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        )
      : value,
  );

const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Rewrites every string in the value, keys included. A key for which `rewriteKey`
 * gives nothing is left out. Non-plain objects such as Dates stay as they are.
 */
const mapStrings = <T>(
  val: T,
  rewrite: (value: string) => string,
  rewriteKey: (key: string) => string | undefined = rewrite,
): T => {
  if (val == null) return val;

  if (typeof val === 'string') return rewrite(val) as T;

  if (Array.isArray(val)) return val.map((item) => mapStrings(item, rewrite, rewriteKey)) as T;

  if (typeof val === 'object') {
    if (!isPlainObject(val)) return val;

    return Object.fromEntries(
      Object.entries(val).flatMap(([key, value]) => {
        const name = rewriteKey(key);
        return name === undefined ? [] : [[name, mapStrings(value, rewrite, rewriteKey)]];
      }),
    ) as T;
  }

  return val;
};

/**
 * Make values safe for PostgreSQL insertion: U+0000 cannot be stored in
 * text/jsonb columns, and a lone surrogate, which `JSON.stringify` writes as an
 * unpaired `\\ud8xx` escape, makes jsonb reject the whole statement (22P02). The
 * lone half becomes U+FFFD, the character UTF-8 encoding already gives it in a
 * text column.
 *
 * Walks the value and rewrites every string in place. It deliberately does NOT
 * round-trip through `JSON.stringify` -> string surgery -> `JSON.parse`.
 *
 * That round trip corrupts any payload whose TEXT spells out a unicode escape
 * for U+0000 (regex character classes, `GROUP_KEY_SEP` constants, smali /
 * Kotlin metadata, base64 dumps — everything a coding agent reads out of real
 * source files). `stringify` doubles that text's leading backslash, so the
 * six-character needle then matches one character late; stripping it eats the
 * escape's own backslash and leaves an orphan trailing backslash, and the
 * re-parse dies with `SyntaxError: Bad escaped character in JSON at position
 * N`. Thrown from the tool-result persist path, that killed the whole agent
 * operation. Operating on decoded values can never reach an escape sequence,
 * so the literal text is left untouched.
 *
 * Mirrors `stripNulDeep` in `@lobechat/heterogeneous-agents`, plus the
 * corrupted-Unicode recovery above.
 */
export const sanitizeNullBytes = <T>(val: T): T => mapStrings(val, sanitizeString);

/**
 * The same for a value that a client sent and a check already looked at. A key with
 * a NUL is left out: cleaned, it could become a key that the check refuses.
 */
export const sanitizeCheckedNullBytes = <T>(val: T): T =>
  mapStrings(val, sanitizeString, (key) => (key.includes(NUL) ? undefined : sanitizeString(key)));

/**
 * The same for text that was read from a file, where a NUL is padding or the end
 * of a string and never a broken escape: what follows it is kept as it is, so
 * `Studio\u00002027` becomes `Studio2027`.
 */
export const stripNullBytes = <T>(val: T): T => mapStrings(val, stripString);
