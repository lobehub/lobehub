/**
 * Matching for the `by-regexp` document load rule.
 *
 * Load rules are evaluated for every turn against the latest user message, so a
 * single slow pattern stalls context assembly for the whole run. Patterns are
 * kept to a subset whose match cost is predictable, and the text they run
 * against is capped. The same subset and cap apply wherever the rule is
 * evaluated (server or browser), and saving a rule is checked against them, so
 * a rule matches the same way everywhere. On Node the match additionally runs
 * under a time budget.
 */

/** Longest pattern a load rule may carry. */
export const MAX_LOAD_RULE_REGEXP_LENGTH = 512;

/** Only the head of the user message is matched against a load rule pattern. */
export const MAX_LOAD_RULE_REGEXP_INPUT_LENGTH = 500;

/**
 * Upper bound on the estimated work of one match (see
 * {@link estimateLoadRuleRegexpWork}), which keeps a worst-case match within a
 * few tens of milliseconds. In practice: one open-ended repetition such as
 * `.*` or `\s+` (two when the pattern starts with `^`), plus a handful of
 * optional parts and alternatives.
 */
export const MAX_LOAD_RULE_REGEXP_WORK = 1_000_000;

/** Time budget for one match when running on Node. */
export const LOAD_RULE_REGEXP_TIMEOUT_MS = 50;

interface GroupFrame {
  /** Paths through the alternatives already closed (`|` adds them up). */
  alternatives: number;
  hasAlternation: boolean;
  hasQuantifier: boolean;
  /** Paths through the last atom, which a following quantifier applies to. */
  last: number;
  /** Paths through the current alternative, up to but excluding the last atom. */
  sequence: number;
}

const createFrame = (): GroupFrame => ({
  alternatives: 0,
  hasAlternation: false,
  hasQuantifier: false,
  last: 1,
  sequence: 1,
});

const closeFrame = (frame: GroupFrame) => frame.alternatives + frame.sequence * frame.last;

const pushAtom = (frame: GroupFrame, paths: number) => {
  frame.sequence *= frame.last;
  frame.last = paths;
};

const BRACE_QUANTIFIER = /^{(\d+)(,(\d*))?}/;

/**
 * Walk a pattern and estimate the worst-case work of matching it against the
 * capped input: the number of ways it can try to match from one position (a
 * repetition multiplies by the number of counts it can take, capped at the
 * input length; `?` by 2; an alternation adds its branches up; consecutive
 * parts multiply), times the number of positions it is tried from (one when the
 * pattern starts with `^` outside any alternation).
 *
 * Returns `null` when the pattern is outside the supported subset regardless of
 * that estimate: back-references, and a repeated group that itself contains a
 * quantifier or an alternation (e.g. `(a+)+`, `(a|ab)*`).
 */
const estimateLoadRuleRegexpWork = (pattern: string): number | null => {
  if (pattern.length > MAX_LOAD_RULE_REGEXP_LENGTH) return null;

  const stack: GroupFrame[] = [createFrame()];
  let lastGroup: GroupFrame | undefined;
  let i = 0;

  while (i < pattern.length) {
    const char = pattern[i];
    const top = stack.at(-1)!;

    if (char === '\\') {
      const next = pattern[i + 1];
      if (next && next >= '1' && next <= '9') return null;
      if (next === 'k' && pattern[i + 2] === '<') return null;
      pushAtom(top, 1);
      lastGroup = undefined;
      i += 2;
      continue;
    }

    if (char === '[') {
      i += 1;
      while (i < pattern.length && pattern[i] !== ']') {
        i += pattern[i] === '\\' ? 2 : 1;
      }
      pushAtom(top, 1);
      lastGroup = undefined;
      i += 1;
      continue;
    }

    if (char === '(') {
      stack.push(createFrame());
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
      if (stack.length === 1) return null;
      const group = stack.pop()!;
      const parent = stack.at(-1)!;
      parent.hasAlternation ||= group.hasAlternation;
      parent.hasQuantifier ||= group.hasQuantifier;
      pushAtom(parent, closeFrame(group));
      lastGroup = group;
      i += 1;
      continue;
    }

    if (char === '|') {
      top.alternatives = closeFrame(top);
      top.sequence = 1;
      top.last = 1;
      top.hasAlternation = true;
      lastGroup = undefined;
      i += 1;
      continue;
    }

    let quantifierLength = 0;
    let min = 0;
    let max = 0;

    if (char === '*' || char === '+') {
      quantifierLength = 1;
      min = char === '*' ? 0 : 1;
      max = Infinity;
    } else if (char === '?') {
      quantifierLength = 1;
      max = 1;
    } else if (char === '{') {
      const match = BRACE_QUANTIFIER.exec(pattern.slice(i));
      if (match) {
        quantifierLength = match[0].length;
        min = Number(match[1]);
        max = match[2] === undefined ? min : match[3] ? Number(match[3]) : Infinity;
      }
    }

    if (quantifierLength > 0) {
      if (max > 1 && lastGroup && (lastGroup.hasQuantifier || lastGroup.hasAlternation)) {
        return null;
      }
      const counts = Math.min(max - min + 1, MAX_LOAD_RULE_REGEXP_INPUT_LENGTH);
      top.last *= Math.max(counts, 1);
      top.hasQuantifier = true;
      lastGroup = undefined;
      i += quantifierLength;
      // lazy modifier
      if (pattern[i] === '?') i += 1;
      continue;
    }

    pushAtom(top, 1);
    lastGroup = undefined;
    i += 1;
  }

  if (stack.length !== 1) return null;

  const root = stack[0];
  const anchored = pattern.startsWith('^') && root.alternatives === 0;
  return closeFrame(root) * (anchored ? 1 : MAX_LOAD_RULE_REGEXP_INPUT_LENGTH);
};

/**
 * Whether a pattern can be used as a load rule: it compiles, stays within the
 * supported subset and its estimated work is within
 * {@link MAX_LOAD_RULE_REGEXP_WORK}. Rules outside of it never match.
 */
export const isLoadRuleRegexpSupported = (pattern: string): boolean => {
  const work = estimateLoadRuleRegexpWork(pattern);
  if (work === null || work > MAX_LOAD_RULE_REGEXP_WORK) return false;

  try {
    new RegExp(pattern, 'i');
    return true;
  } catch {
    return false;
  }
};

/** Explains the limits when a load rule pattern is rejected. */
export const LOAD_RULE_REGEXP_UNSUPPORTED_MESSAGE =
  'regexp is not supported for load rules: use a valid pattern without back-references or repeated groups that contain a quantifier or "|", with at most one open-ended repetition such as .* or \\s+ (two when it starts with ^) and only a few optional parts or alternatives';

type RegexpRunner = (pattern: string, input: string) => boolean;

interface VmLike {
  createContext: (sandbox: Record<string, unknown>) => Record<string, unknown>;
  Script: new (code: string) => {
    runInContext: (context: object, options: { timeout: number }) => unknown;
  };
}

let timedRunner: RegexpRunner | null | undefined;

/**
 * On Node, run the match inside a `vm` context so it can also be interrupted
 * once it exceeds the time budget. Elsewhere (browser) there is no such hook and
 * the supported subset alone keeps the match bounded.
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
 * Test a `by-regexp` load rule pattern (case-insensitive) against the head of a
 * user message. Unsupported or invalid patterns, and matches that run out of
 * time, count as "no match".
 */
export const testLoadRuleRegexp = (pattern: string | undefined, input: string | undefined) => {
  if (!pattern || !input) return false;
  if (!isLoadRuleRegexpSupported(pattern)) return false;

  const head = input.slice(0, MAX_LOAD_RULE_REGEXP_INPUT_LENGTH);

  try {
    const run = getTimedRunner();
    return run ? run(pattern, head) : new RegExp(pattern, 'i').test(head);
  } catch {
    return false;
  }
};
