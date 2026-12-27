/**
 * Custom emoji in messages. A message carries one as the token `<:name:emj_xxx>`, the way Discord
 * writes `<:name:id>`. Lobot reads the same token, so both apps show a message alike.
 *
 * Names are letters (with their marks), digits and `_` in any script.
 */
const NAME = String.raw`(?:[\p{L}\p{N}_]\p{M}*)+`;
const TOKEN = new RegExp(String.raw`<:(${NAME}):(emj_[\dA-Za-z]{12})>`, 'gu');

/** A token whose id is still being written at the end of a streaming reply. */
const UNFINISHED_TOKEN = new RegExp(
  String.raw`<:(${NAME}):(?:e|em|emj|emj_[\dA-Za-z]{0,12})?$`,
  'u',
);

export interface CustomEmojiRef {
  /** Absent while the token is still being written. */
  id?: string;
  name: string;
}

/** Text split around its custom emoji tokens. */
export const splitCustomEmoji = (text: string): (CustomEmojiRef | string)[] => {
  const parts: (CustomEmojiRef | string)[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ id: match[2], name: match[1] });
    last = match.index + match[0].length;
  }
  const rest = text.slice(last);
  const unfinished = UNFINISHED_TOKEN.exec(rest);
  if (unfinished) {
    if (unfinished.index > 0) parts.push(rest.slice(0, unfinished.index));
    parts.push({ name: unfinished[1] });
  } else if (rest) parts.push(rest);
  return parts;
};

/** Whether the text is one token and nothing else; `<:name:em` counts while it may still grow. */
export const isCustomEmojiToken = (text: string): boolean => {
  const parts = splitCustomEmoji(text);
  return parts.length === 1 && typeof parts[0] !== 'string';
};
