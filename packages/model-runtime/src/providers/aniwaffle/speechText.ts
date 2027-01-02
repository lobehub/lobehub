import { ANIWAFFLE_EMOTIONS } from 'model-bank';

/** Waffle's paired tags. The first group directs the whole line, so `emotion` adds no other. */
const DIRECTIONS = [
  ...ANIWAFFLE_EMOTIONS,
  'aroused',
  'center',
  'left:near',
  'left:far',
  'right:near',
  'right:far',
].join('|');
const DELIVERIES = 'whispering|shouting';
/** One-shot sounds, the only tags in square brackets. */
const SOUNDS = 'sighing|gasping|panting|sniffing|laughing|groaning|crying|coughing|licking';

/** What Waffle reads as syntax: an escape, a tag, or a bracket or backslash on its own. */
const SYNTAX = new RegExp(
  String.raw`\\[<>[\\\]]|</?(?:(${DIRECTIONS})|${DELIVERIES})>|\[(?:${SOUNDS})\]|[<[\\]`,
  'g',
);

/**
 * Text sent to Aniwaffle. Waffle refuses the whole request on an unknown tag, so every `[`, `<`
 * or `\` that is not part of a Waffle tag or an escape gets a backslash and is spoken.
 * `emotion` wraps the text in an emotion tag unless it already has an emotion or position tag.
 * @see https://aniwaffle.com/docs/emotion-tags
 */
export const buildAniwaffleText = (input: string, emotion?: string) => {
  let directed = false;
  const text = input.trim().replaceAll(SYNTAX, (token, direction?: string) => {
    if (direction) directed = true;
    return token.length > 1 ? token : `\\${token}`;
  });

  if (!text || !emotion || emotion === 'neutral' || directed) return text;
  return `<${emotion}>${text}</${emotion}>`;
};
