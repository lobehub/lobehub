// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildAniwaffleText } from './speechText';

describe('buildAniwaffleText', () => {
  it.each([
    '<happy>Hi!</happy> [laughing] <whispering>Bye.</whispering>',
    '<left:near><sad>Here.</sad></left:near>',
    // Aniwaffle answers an unclosed span with an error.
    '<happy>Hi',
    'Press \\[Enter\\] or \\<Tab\\>, not \\\\',
    'これは**大事**です',
    '「猫」【朗読】🐈',
  ])('sends Waffle tags, escapes and plain text unchanged: %s', (text) => {
    expect(buildAniwaffleText(text)).toBe(text);
  });

  it.each([
    ['Press [Enter]', 'Press \\[Enter]'],
    ['a<b and c>d', 'a\\<b and c>d'],
    ['[笑]', '\\[笑]'],
    // Square brackets are only for sounds, and tags are lower case.
    ['[happy] <Happy>', '\\[happy] \\<Happy>'],
    ['[docs](https://example.org)', '\\[docs](https://example.org)'],
    ['C:\\path', 'C:\\\\path'],
    ['Hi <think>there</think>', 'Hi \\<think>there\\</think>'],
  ])('escapes any other bracket or backslash: %s', (input, expected) => {
    expect(buildAniwaffleText(input)).toBe(expected);
  });

  it.each([
    ['Hi. <whispering>Bye.</whispering>', '<sad>Hi. <whispering>Bye.</whispering></sad>'],
    ['Say \\<happy>', '<sad>Say \\<happy></sad>'],
    ['<happy>Hi.</happy>', '<happy>Hi.</happy>'],
    ['<right:far>Hi.</right:far>', '<right:far>Hi.</right:far>'],
  ])('adds the emotion unless a tag already directs the text: %s', (input, expected) => {
    expect(buildAniwaffleText(input, 'sad')).toBe(expected);
  });

  it('adds no tag for the neutral emotion', () => {
    expect(buildAniwaffleText('Hi.', 'neutral')).toBe('Hi.');
  });
});
