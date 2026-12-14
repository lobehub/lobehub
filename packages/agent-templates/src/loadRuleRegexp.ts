/**
 * Matching for the `by-regexp` document load rule.
 *
 * Load rules are evaluated for every turn against the latest user message, so a
 * single slow pattern stalls context assembly for the whole run. Patterns are
 * kept to a predictable subset, the text they run against is capped, and on
 * Node the match runs under a time budget.
 */

/** Longest pattern a load rule may carry. */
export const MAX_LOAD_RULE_REGEXP_LENGTH = 512;

/** Only the head of the user message is matched against a load rule pattern. */
export const MAX_LOAD_RULE_REGEXP_INPUT_LENGTH = 4000;

/** Time budget for one match when running on Node. */
export const LOAD_RULE_REGEXP_TIMEOUT_MS = 50;

interface GroupFrame {
  hasAlternation: boolean;
  hasQuantifier: boolean;
}

const BRACE_QUANTIFIER = /^{(\d+)(,(\d*))?}/;

/**
 * Whether a pattern stays within the subset load rules support.
 *
 * Rejected: back-references, and a repeated group that itself contains a
 * quantifier or an alternation (e.g. `(a+)+`, `(a|ab)*`). Those shapes make the
 * match time depend on the input in ways that cannot be bounded up front.
 * Syntax errors are left to the RegExp constructor.
 */
export const isLoadRuleRegexpSupported = (pattern: string): boolean => {
  if (pattern.length > MAX_LOAD_RULE_REGEXP_LENGTH) return false;

  const stack: GroupFrame[] = [{ hasAlternation: false, hasQuantifier: false }];
  let lastGroup: GroupFrame | undefined;
  let i = 0;

  while (i < pattern.length) {
    const char = pattern[i];
    const top = stack.at(-1)!;

    if (char === '\\') {
      const next = pattern[i + 1];
      if (next && next >= '1' && next <= '9') return false;
      if (next === 'k' && pattern[i + 2] === '<') return false;
      lastGroup = undefined;
      i += 2;
      continue;
    }

    if (char === '[') {
      i += 1;
      while (i < pattern.length && pattern[i] !== ']') {
        i += pattern[i] === '\\' ? 2 : 1;
      }
      lastGroup = undefined;
      i += 1;
      continue;
    }

    if (char === '(') {
      stack.push({ hasAlternation: false, hasQuantifier: false });
      lastGroup = undefined;
      i += 1;
      if (pattern[i] === '?') {
        // (?: (?= (?! (?<= (?<! (?<name>
        i += 1;
        if (pattern[i] === '<' && pattern[i + 1] !== '=' && pattern[i + 1] !== '!') {
          const end = pattern.indexOf('>', i);
          i = end === -1 ? pattern.length : end + 1;
        } else {
          i += pattern[i] === '<' ? 2 : 1;
        }
      }
      continue;
    }

    if (char === ')') {
      if (stack.length === 1) return false;
      const group = stack.pop()!;
      const parent = stack.at(-1)!;
      parent.hasAlternation ||= group.hasAlternation;
      parent.hasQuantifier ||= group.hasQuantifier;
      lastGroup = group;
      i += 1;
      continue;
    }

    if (char === '|') {
      top.hasAlternation = true;
      lastGroup = undefined;
      i += 1;
      continue;
    }

    let quantifierLength = 0;
    let repeats = false;

    if (char === '*' || char === '+') {
      quantifierLength = 1;
      repeats = true;
    } else if (char === '?') {
      quantifierLength = 1;
    } else if (char === '{') {
      const match = BRACE_QUANTIFIER.exec(pattern.slice(i));
      if (match) {
        quantifierLength = match[0].length;
        const max =
          match[2] === undefined ? Number(match[1]) : match[3] ? Number(match[3]) : Infinity;
        repeats = max > 1;
      }
    }

    if (quantifierLength > 0) {
      if (repeats && lastGroup && (lastGroup.hasQuantifier || lastGroup.hasAlternation)) {
        return false;
      }
      top.hasQuantifier = true;
      lastGroup = undefined;
      i += quantifierLength;
      // lazy modifier
      if (pattern[i] === '?') i += 1;
      continue;
    }

    lastGroup = undefined;
    i += 1;
  }

  return stack.length === 1;
};

type RegexpRunner = (pattern: string, input: string) => boolean;

interface VmLike {
  createContext: (sandbox: Record<string, unknown>) => Record<string, unknown>;
  Script: new (code: string) => {
    runInContext: (context: object, options: { timeout: number }) => unknown;
  };
}

let timedRunner: RegexpRunner | null | undefined;

/**
 * On Node, run the match inside a `vm` context so it can be interrupted once it
 * exceeds the time budget. Elsewhere (browser) there is no such hook and the
 * pattern/input limits above are what keeps the match bounded.
 */
const getTimedRunner = (): RegexpRunner | null => {
  if (timedRunner !== undefined) return timedRunner;

  timedRunner = null;
  try {
    const getBuiltinModule = (
      globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
    ).process?.getBuiltinModule;
    const vm = getBuiltinModule?.('node:vm') as VmLike | undefined;
    if (!vm?.Script || !vm.createContext) return timedRunner;

    const context = vm.createContext({ input: '', pattern: '' });
    const script = new vm.Script('new RegExp(pattern, "i").test(input)');

    timedRunner = (pattern, input) => {
      context.pattern = pattern;
      context.input = input;
      try {
        return script.runInContext(context, { timeout: LOAD_RULE_REGEXP_TIMEOUT_MS }) === true;
      } finally {
        context.input = '';
      }
    };
  } catch {
    timedRunner = null;
  }

  return timedRunner;
};

/**
 * Test a `by-regexp` load rule pattern (case-insensitive) against a user
 * message. Unsupported or invalid patterns, and matches that run out of time,
 * count as "no match".
 */
export const testLoadRuleRegexp = (pattern: string | undefined, input: string | undefined) => {
  if (!pattern || !input) return false;
  if (!isLoadRuleRegexpSupported(pattern)) return false;

  const text =
    input.length > MAX_LOAD_RULE_REGEXP_INPUT_LENGTH
      ? input.slice(0, MAX_LOAD_RULE_REGEXP_INPUT_LENGTH)
      : input;

  try {
    const run = getTimedRunner();
    return run ? run(pattern, text) : new RegExp(pattern, 'i').test(text);
  } catch {
    return false;
  }
};
