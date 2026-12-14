import {
  isLoadRuleRegexpSupported,
  MAX_LOAD_RULE_REGEXP_INPUT_LENGTH,
  MAX_LOAD_RULE_REGEXP_LENGTH,
  testLoadRuleRegexp,
} from '@lobechat/agent-templates';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('isLoadRuleRegexpSupported', () => {
  it.each([
    'invoice',
    '^deploy\\s+\\w+',
    '(deploy|release) to prod',
    '(?:foo|bar)?baz',
    '\\d{3}-\\d{4}',
    '[(+*)]+',
    '(?<env>prod|staging)',
    '(?<=v)\\d+',
    '(ab){2}',
    '(ab)+',
    'a{1,}',
  ])('accepts %s', (pattern) => {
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

  // Without the time budget this match would not finish within the test timeout.
  it('gives up on patterns that run past the time budget', () => {
    expect(
      testLoadRuleRegexp('\\s*\\s*\\s*\\s*x', ' '.repeat(MAX_LOAD_RULE_REGEXP_INPUT_LENGTH)),
    ).toBe(false);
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
    expect(untimed('\\d+-\\d+', 'ticket 12-34')).toBe(true);
  });

  it('skips patterns with many repeating quantifiers', async () => {
    const { MAX_UNTIMED_LOAD_RULE_REGEXP_REPEATS, testLoadRuleRegexp: untimed } =
      await loadUntimed();
    const pattern = `^${'a+'.repeat(MAX_UNTIMED_LOAD_RULE_REGEXP_REPEATS + 1)}$`;
    expect(untimed(pattern, 'aaaa')).toBe(false);
  });

  it('only looks at a shorter head of the message', async () => {
    const { MAX_UNTIMED_LOAD_RULE_REGEXP_INPUT_LENGTH, testLoadRuleRegexp: untimed } =
      await loadUntimed();
    const message = `${'a'.repeat(MAX_UNTIMED_LOAD_RULE_REGEXP_INPUT_LENGTH)}needle`;
    expect(untimed('needle', message)).toBe(false);
  });
});
