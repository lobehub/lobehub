import {
  isLoadRuleRegexpSupported,
  MAX_LOAD_RULE_REGEXP_INPUT_LENGTH,
  MAX_LOAD_RULE_REGEXP_LENGTH,
  testLoadRuleRegexp,
} from '@lobechat/agent-templates';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SUPPORTED = [
  'invoice',
  'weather|forecast|rain|temperature|humidity',
  '^deploy\\s+\\w+',
  'deploy\\s+to',
  'foo.*bar',
  '(deploy|release) to prod',
  '(foo|bar).*(baz|qux)',
  '(?:foo|bar)?baz',
  '\\d{3}-\\d{4}',
  '[(+*)]+',
  '(?<env>prod|staging)',
  '(?<=v)\\d+',
  '(ab){2}',
  '(ab)+',
  'a{1,}',
  '^\\s*hello\\b',
];

// Patterns whose worst-case match cost is too high to evaluate on every turn.
const TOO_COSTLY = [
  // optional parts multiply just like repetitions
  `^${'a?'.repeat(30)}b$`,
  `^${'a{0,1}'.repeat(30)}b$`,
  `${'(?:a|a)'.repeat(30)}b`,
  // too many open-ended repetitions
  'a+a+b',
  '^a+a+a+b',
  '^\\s*foo\\s+bar\\s*$',
  '^foo.*bar.*baz.*qux$',
  // `^` only anchors when it is not one of several alternatives
  '^a+a+b|c',
];

describe('isLoadRuleRegexpSupported', () => {
  it.each(SUPPORTED)('accepts %s', (pattern) => {
    expect(isLoadRuleRegexpSupported(pattern)).toBe(true);
  });

  it.each([
    '^(a+)+$',
    '(a*)*b',
    '(?:\\w+\\s?)+$',
    '(a|aa)+$',
    '(a|b){2,}',
    '((ab)*c)+',
    '(x+x+)+y',
    '(a?){30}',
    '(a)\\1',
    '(?<x>a)\\k<x>',
    '([unclosed',
    'a)',
    'a**',
    ...TOO_COSTLY,
  ])('rejects %s', (pattern) => {
    expect(isLoadRuleRegexpSupported(pattern)).toBe(false);
  });

  it('rejects overly long patterns', () => {
    expect(isLoadRuleRegexpSupported('a'.repeat(MAX_LOAD_RULE_REGEXP_LENGTH + 1))).toBe(false);
  });
});

describe('testLoadRuleRegexp', () => {
  it('matches case-insensitively', () => {
    expect(testLoadRuleRegexp('^deploy\\s+\\w+', 'Deploy web')).toBe(true);
    expect(testLoadRuleRegexp('invoice', 'nothing here')).toBe(false);
  });

  it('is false for missing pattern, missing input or invalid pattern', () => {
    expect(testLoadRuleRegexp(undefined, 'x')).toBe(false);
    expect(testLoadRuleRegexp('x', undefined)).toBe(false);
    expect(testLoadRuleRegexp('', 'x')).toBe(false);
    expect(testLoadRuleRegexp('x', '')).toBe(false);
    expect(testLoadRuleRegexp('([unclosed', 'x')).toBe(false);
  });

  it('only looks at the head of very long messages', () => {
    const message = `${'a'.repeat(MAX_LOAD_RULE_REGEXP_INPUT_LENGTH)}needle`;
    expect(testLoadRuleRegexp('needle', message)).toBe(false);
    expect(testLoadRuleRegexp('^a+', message)).toBe(true);
  });

  it('does not evaluate nested repetition', () => {
    expect(testLoadRuleRegexp('^(a+)+$', `${'a'.repeat(40)}b`)).toBe(false);
  });

  it('does not evaluate patterns that are too costly, even when they would match', () => {
    expect(testLoadRuleRegexp('^\\s*foo\\s+bar\\s*$', 'foo bar')).toBe(false);
    expect(testLoadRuleRegexp(`^${'a?'.repeat(30)}b$`, 'aab')).toBe(false);
  });
});

describe('testLoadRuleRegexp without a time budget (browser)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const loadUntimed = async () => {
    vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined as never);
    vi.resetModules();
    return import('@lobechat/agent-templates');
  };

  it('still matches simple patterns', async () => {
    const { testLoadRuleRegexp: untimed } = await loadUntimed();
    expect(untimed('^deploy\\s+\\w+', 'Deploy web')).toBe(true);
    expect(untimed('\\d+-\\d{2}', 'ticket 12-34')).toBe(true);
  });

  // Without the cost check these would not finish within the test timeout.
  it('skips chains of optional parts and alternatives', async () => {
    const { testLoadRuleRegexp: untimed } = await loadUntimed();
    expect(untimed(`^${'a?'.repeat(30)}b$`, `${'a'.repeat(24)}c`)).toBe(false);
    expect(untimed(`^${'a{0,1}'.repeat(30)}b$`, `${'a'.repeat(24)}c`)).toBe(false);
    expect(untimed(`${'(?:a|a)'.repeat(30)}b`, 'a'.repeat(40))).toBe(false);
    expect(untimed(`^${'a+'.repeat(3)}$`, `${'a'.repeat(400)}b`)).toBe(false);
  });

  it('only looks at the head of very long messages', async () => {
    const { testLoadRuleRegexp: untimed } = await loadUntimed();
    const message = `${'a'.repeat(MAX_LOAD_RULE_REGEXP_INPUT_LENGTH)}needle`;
    expect(untimed('needle', message)).toBe(false);
  });

  // Saving a rule is checked with `isLoadRuleRegexpSupported`, so any rule that
  // can be saved has to match the same way with and without the time budget.
  it.each([
    ...SUPPORTED.map((pattern) => [pattern, 'deploy to prod: foo bar 123-4567 (+) v2'] as const),
    ['^\\s*foo\\s+bar\\s*$', 'foo bar'] as const,
    ['^foo.*bar.*baz.*qux$', 'foo bar baz qux'] as const,
    ['needle', `${'x'.repeat(MAX_LOAD_RULE_REGEXP_INPUT_LENGTH)}needle`] as const,
  ])('matches %s the same way as with a time budget', async (pattern, input) => {
    const timed = testLoadRuleRegexp(pattern, input);
    const { testLoadRuleRegexp: untimed } = await loadUntimed();
    expect(untimed(pattern, input)).toBe(timed);
  });
});
