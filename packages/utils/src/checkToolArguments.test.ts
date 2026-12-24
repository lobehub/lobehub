import { describe, expect, it } from 'vitest';

import { checkToolArguments } from './checkToolArguments';

describe('checkToolArguments', () => {
  it.each([undefined, '', '  ', '{}', '{"a": 1}', '[1]'])('passes %j', (args) => {
    expect(checkToolArguments(args)).toBeUndefined();
  });

  it('rejects a payload cut off inside a string and echoes it', () => {
    const args = '{"title": "Q4", "body": "Revenue fell 4%. Do NOT publish before the board me';
    const error = checkToolArguments(args);

    expect(error?.code).toBe('TRUNCATED_ARGUMENTS');
    expect(error?.message).toMatch(/unterminated string/);
    expect(error?.message).not.toMatch(/max_tokens/);
    expect(error?.content).toContain(args);
  });

  it('rejects a payload cut off between keys', () => {
    expect(checkToolArguments('{"title": "Q4",')?.code).toBe('TRUNCATED_ARGUMENTS');
  });

  it('rejects balanced but malformed JSON', () => {
    expect(checkToolArguments('{title: "Q4"}')?.code).toBe('INVALID_JSON_ARGUMENTS');
  });
});
