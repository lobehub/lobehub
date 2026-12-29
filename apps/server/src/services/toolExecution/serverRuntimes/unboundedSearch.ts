/**
 * Refuse shell searches that walk a whole home folder or file system.
 *
 * `find ~ …`, `grep -r … /` and friends run for minutes on a real machine
 * (node_modules, caches, Library, cloud drives), and the run waits on them: a
 * single `vercel env pull` once spent 72% of its 7m46s in three such commands.
 * The approval blacklist cannot stop them — an auto-run session skips it — so
 * `runCommand` checks the command before it reaches the device and answers
 * with a structured error that tells the model what to run instead.
 *
 * What is refused:
 * - `find` rooted at the home folder or `/` (or anything above a user's home),
 *   unless `-maxdepth` keeps it to 2 levels.
 * - `grep -r` / `rg` / `fd` / `ag` rooted there, whatever they exclude.
 * - `grep -r` over a whole working directory (`.`, no path, or the bound
 *   directory itself) without `--exclude-dir`: plain grep descends into
 *   node_modules and .git, which is where a repo search spends its minutes.
 *   `rg`, `fd` and `ag` honour .gitignore, so they are fine there.
 *
 * A relative path is judged against where the command runs: the run's working
 * directory (which may itself be a home folder), or the home folder when the
 * run has none (the device's fallback), updated by `cd` segments earlier in the
 * same command line. `rg` and `ag` fed by a pipe read that instead of walking.
 *
 * This is a guard against the common shapes, not a shell interpreter: quoted
 * text, `;`/`&&`/`||`/`|` chains, env prefixes, common wrappers and
 * `sh -c '…'` are understood; anything cleverer runs as before.
 */

export const UNBOUNDED_SEARCH_ERROR_CODE = 'UNBOUNDED_SEARCH';

/** `find -maxdepth` at or below this stays cheap even from the home folder. */
const MAX_SHALLOW_FIND_DEPTH = 2;

type Location = 'broad' | 'bounded';

interface Word {
  /** Whether any part of the word was quoted (it cannot be an operator). */
  quoted?: boolean;
  /** Unquoted value. */
  text: string;
  /** Whether a leading `~` was unquoted, i.e. the shell expands it. */
  tildeExpands: boolean;
}

export interface UnboundedSearch {
  /** The command that was refused, e.g. `find` or `grep -r`. */
  program: string;
  reason: 'broad-root' | 'no-exclude';
  /** The search root as the model wrote it (`.` when it named none). */
  root: string;
}

const SEPARATORS = new Set([';', '&&', '||', '|', '&', '\n', '(', ')', '|&']);

/** Split a command line into words, keeping chain operators as separate tokens. */
const tokenize = (command: string): Array<Word | string> => {
  const tokens: Array<Word | string> = [];
  let text = '';
  let started = false;
  let tildeExpands = false;
  let quoted = false;
  let quote: '"' | "'" | undefined;

  const flush = () => {
    if (started) tokens.push({ quoted, text, tildeExpands });
    text = '';
    started = false;
    tildeExpands = false;
    quoted = false;
  };

  for (let i = 0; i < command.length; i++) {
    const char = command[i];

    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === '\\' && quote === '"' && i + 1 < command.length) text += command[++i];
      else text += char;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      quoted = true;
      continue;
    }
    if (char === '\\' && i + 1 < command.length) {
      const next = command[++i];
      // A backslash-newline continues the line.
      if (next !== '\n') {
        text += next;
        started = true;
      }
      continue;
    }
    if (char === ' ' || char === '\t') {
      flush();
      continue;
    }

    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      flush();
      tokens.push(two);
      i++;
      continue;
    }
    // Redirections like `2>&1` / `&>file` are not chain operators.
    if (char === '&' && (command[i - 1] === '>' || command[i + 1] === '>')) {
      text += char;
      started = true;
      continue;
    }
    if (SEPARATORS.has(char)) {
      flush();
      tokens.push(char);
      continue;
    }

    if (!started && char === '~') tildeExpands = true;
    text += char;
    started = true;
  }
  flush();
  return tokens;
};

/** `>`, `2>`, `>>`, `&>`, `<`, optionally with the target attached (`2>/dev/null`). */
const REDIRECTION = /^(?:\d*|&)(?:>>?|<)&?(.*)$/;

/** Drop redirections (and a detached target) so they are not read as search roots. */
const withoutRedirections = (segment: Word[]): Word[] => {
  const words: Word[] = [];
  for (let index = 0; index < segment.length; index++) {
    const word = segment[index];
    const match = word.quoted ? null : REDIRECTION.exec(word.text);
    if (!match) {
      words.push(word);
      continue;
    }
    if (!match[1]) index++;
  }
  return words;
};

interface Segment {
  /** Whether stdin comes from a pipe or a file. */
  hasInput: boolean;
  words: Word[];
}

const readsFile = (word: Word) => !word.quoted && /^\d*</.test(word.text);

const splitSegments = (tokens: Array<Word | string>): Segment[] => {
  const segments: Segment[] = [{ hasInput: false, words: [] }];
  for (const token of tokens) {
    const current = segments.at(-1)!;
    if (typeof token !== 'string') {
      current.words.push(token);
      continue;
    }
    // `… | (rg x)`: the group inherits the pipe.
    const keepsInput = token === '(' && current.words.length === 0 && current.hasInput;
    segments.push({ hasInput: token === '|' || token === '|&' || keepsInput, words: [] });
  }
  return segments
    .map(({ hasInput, words }) => ({
      hasInput: hasInput || words.some(readsFile),
      words: withoutRedirections(words),
    }))
    .filter(({ words }) => words.length > 0);
};

const HOME_REFERENCES = new Set(['$HOME', '${HOME}']);

const stripTrailingSlashes = (value: string) =>
  value.length > 1 ? value.replace(/[/\\]+$/, '') || value[0] : value;

/**
 * A path that covers a home folder or more: `~`, `$HOME`, `/`, `/Users`,
 * `/Users/<name>`, `/home/<name>`, `/root`, a bare Windows drive or profile.
 */
const isBroadPath = (word: Word): boolean => {
  const value = stripTrailingSlashes(word.text);
  if (word.tildeExpands && /^~[^/\\]*$/.test(value)) return true;
  if (HOME_REFERENCES.has(value)) return true;
  if (value === '/' || value === '/root' || value === '/Volumes' || value === '/System')
    return true;
  if (/^\/(?:Users|home)(?:\/[^/]+)?$/.test(value)) return true;
  if (/^[a-z]:(?:[/\\](?:users(?:[/\\][^/\\]+)?)?)?$/i.test(value)) return true;
  if (/^%(?:userprofile|homepath)%$/i.test(value)) return true;
  return false;
};

/** Where the run's commands start. Without a directory the device uses the home folder. */
const locateWorkingDirectory = (workingDirectory?: string): Location =>
  !workingDirectory || isBroadPath({ text: workingDirectory, tildeExpands: true })
    ? 'broad'
    : 'bounded';

const CURRENT_DIRECTORY: Word = { text: '.', tildeExpands: false };

const isWholeDirectory = (value: string) => value === '.' || value === './';

interface ShellContext {
  /** Where a relative path points before any `cd`. */
  base: Location;
  workingDirectory?: string;
}

/** Where a search root lands, given where the command runs. */
const locate = (word: Word, cwd: Location): Location => {
  if (isBroadPath(word)) return 'broad';
  if (isWholeDirectory(word.text)) return cwd;
  return 'bounded';
};

const isSameDirectory = (value: string, workingDirectory?: string) =>
  !!workingDirectory && stripTrailingSlashes(value) === stripTrailingSlashes(workingDirectory);

const WRAPPERS = new Set(['sudo', 'time', 'nice', 'nohup', 'command', 'exec', 'env', 'caffeinate']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);

const programName = (word: Word) => word.text.split(/[/\\]/).at(-1) ?? word.text;

/** Drop env assignments and wrapper commands in front of the real program. */
const unwrap = (segment: Word[]): Word[] => {
  let index = 0;
  while (index < segment.length) {
    const word = segment[index];
    if (/^[A-Za-z_]\w*=/.test(word.text)) {
      index++;
      continue;
    }
    if (WRAPPERS.has(programName(word))) {
      index++;
      // Skip the wrapper's own flags (`sudo -u x`, `nice -n 10`) loosely.
      while (index < segment.length && segment[index].text.startsWith('-')) index++;
      continue;
    }
    break;
  }
  return segment.slice(index);
};

const checkFind = (args: Word[], cwd: Location): UnboundedSearch | undefined => {
  let index = 0;
  // Leading symlink / optimisation options come before the paths.
  while (index < args.length && /^-(?:[HLP]|O\d*|D)$/.test(args[index].text)) {
    index += args[index].text === '-D' ? 2 : 1;
  }
  const roots: Word[] = [];
  while (index < args.length && !/^[-(!)]|^\\\(/.test(args[index].text)) {
    roots.push(args[index]);
    index++;
  }
  if (roots.length === 0) roots.push(CURRENT_DIRECTORY);

  const maxDepthAt = args.findIndex((word) => word.text === '-maxdepth');
  const maxDepth = maxDepthAt === -1 ? undefined : Number(args[maxDepthAt + 1]?.text);
  if (maxDepth !== undefined && Number.isFinite(maxDepth) && maxDepth <= MAX_SHALLOW_FIND_DEPTH)
    return;

  const broad = roots.find((root) => locate(root, cwd) === 'broad');
  if (broad) return { program: 'find', reason: 'broad-root', root: broad.text };
};

interface ParsedArgs {
  /** Every option given, by its short letter or long name, with its value if it takes one. */
  options: Map<string, Word[]>;
  positionals: Word[];
}

/** Whether an option takes a value; `next` is the word a detached value would be. */
type TakesValue = (name: string, next?: Word) => boolean;

/**
 * Separate options (with their values) from positionals, so an option's value
 * is never read as the pattern or a search root. `stopAt` names options whose
 * remaining words belong to another command (`fd -x`).
 */
const parseArgs = (args: Word[], takesValue: TakesValue, stopAt?: Set<string>): ParsedArgs => {
  const options: ParsedArgs['options'] = new Map();
  const positionals: Word[] = [];
  const record = (name: string, value?: Word) => {
    options.set(name, [...(options.get(name) ?? []), ...(value ? [value] : [])]);
  };

  for (let index = 0; index < args.length; index++) {
    const { text } = args[index];
    if (text === '--') {
      positionals.push(...args.slice(index + 1));
      break;
    }
    // A lone `-` is stdin, not an option.
    if (!text.startsWith('-') || text === '-') {
      positionals.push(args[index]);
      continue;
    }

    if (text.startsWith('--')) {
      const equals = text.indexOf('=');
      const name = text.slice(2, equals === -1 ? undefined : equals);
      if (stopAt?.has(name)) break;
      if (equals !== -1) record(name, { text: text.slice(equals + 1), tildeExpands: false });
      else if (takesValue(name, args[index + 1])) record(name, args[++index]);
      else record(name);
      continue;
    }

    let stopped = false;
    for (let at = 1; at < text.length; at++) {
      const name = text[at];
      if (stopAt?.has(name)) {
        stopped = true;
        break;
      }
      const attached = text.slice(at + 1);
      if (!takesValue(name, attached ? undefined : args[index + 1])) {
        record(name);
        continue;
      }
      record(name, attached ? { text: attached, tildeExpands: false } : args[++index]);
      break;
    }
    if (stopped) break;
  }
  return { options, positionals };
};

const hasAny = ({ options }: ParsedArgs, names: string[]) =>
  names.some((name) => options.has(name));

const valuesOf = ({ options }: ParsedArgs, names: string[]) =>
  names.flatMap((name) => options.get(name) ?? []);

const oneOf = (names: string): TakesValue => {
  const set = new Set(names.split(/\s+/));
  return (name) => set.has(name);
};

const GREP_TAKES_VALUE = oneOf(
  'e f m A B C d D regexp file max-count after-context before-context context directories devices include exclude exclude-dir exclude-from binary-files label group-separator',
);

const checkGrep = (
  program: string,
  args: Word[],
  cwd: Location,
  workingDirectory?: string,
): UnboundedSearch | undefined => {
  const parsed = parseArgs(args, GREP_TAKES_VALUE);
  const recursive =
    program === 'rgrep' ||
    hasAny(parsed, ['r', 'R', 'recursive', 'dereference-recursive']) ||
    valuesOf(parsed, ['d', 'directories']).some(({ text }) => text === 'recurse');
  if (!recursive) return;

  const hasPatternOption = hasAny(parsed, ['e', 'f', 'regexp', 'file']);
  const roots = hasPatternOption ? parsed.positionals : parsed.positionals.slice(1);
  if (roots.length === 0) roots.push(CURRENT_DIRECTORY);

  const label = `${program} -r`;
  const broad = roots.find((root) => locate(root, cwd) === 'broad');
  if (broad) return { program: label, reason: 'broad-root', root: broad.text };

  if (hasAny(parsed, ['exclude-dir'])) return;
  const whole = roots.find(
    (root) => isWholeDirectory(root.text) || isSameDirectory(root.text, workingDirectory),
  );
  if (whole) return { program: label, reason: 'no-exclude', root: whole.text };
};

const RG_TAKES_VALUE = oneOf(
  'e f E m j g d t T A B C M r regexp file pre pre-glob dfa-size-limit encoding engine max-count regex-size-limit threads glob iglob ignore-file max-depth maxdepth max-filesize type type-not type-add type-clear after-context before-context color colors context context-separator field-context-separator field-match-separator hostname-bin hyperlink-format max-columns path-separator replace sort sortr generate',
);

const AG_TAKES_VALUE = oneOf(
  'A B G g m p W ackmate-dir-filter color-line-number color-match color-path depth filename-pattern file-search-regex ignore ignore-dir left-context right-context max-count pager path-to-ignore width workers',
);

const FD_TAKES_VALUE = oneOf(
  'd E t e S o c j C and max-depth maxdepth min-depth exact-depth exclude type extension size changed-within change-newer-than newer changed-after changed-before change-older-than older owner format batch-size ignore-file color ignore-contain threads max-buffer-time max-results base-directory path-separator search-path',
);

/** The words after these are the command `fd` runs per match. */
const FD_EXEC_OPTIONS = new Set(['x', 'X', 'exec', 'exec-batch']);

/** What `rg` / `ag` walk: nothing when they only print information or read stdin. */
const contentSearchRoots = (program: string, args: Word[], hasInput: boolean): Word[] => {
  const isRg = program === 'rg';
  const parsed = parseArgs(
    args,
    isRg
      ? RG_TAKES_VALUE
      : // `ag -C` takes its count only when a number follows.
        (name, next) => (name === 'C' ? /^\d+$/.test(next?.text ?? '') : AG_TAKES_VALUE(name)),
  );
  const listsFiles = hasAny(parsed, isRg ? ['files'] : ['g', 'filename-pattern']);
  const hasPatternOption = listsFiles || (isRg && hasAny(parsed, ['e', 'f', 'regexp', 'file']));
  // No pattern at all: `--version`, `--type-list`, or a usage error.
  if (!hasPatternOption && parsed.positionals.length === 0) return [];

  const roots = hasPatternOption ? parsed.positionals : parsed.positionals.slice(1);
  if (roots.length > 0) return roots;
  return hasInput && !listsFiles ? [] : [CURRENT_DIRECTORY];
};

/** rg / ag honour .gitignore, so only a home- or root-wide walk is refused. */
const checkContentSearch = (
  program: string,
  args: Word[],
  cwd: Location,
  hasInput: boolean,
): UnboundedSearch | undefined => {
  const broad = contentSearchRoots(program, args, hasInput).find(
    (root) => locate(root, cwd) === 'broad',
  );
  if (broad) return { program, reason: 'broad-root', root: broad.text };
};

/** fd honours .gitignore too. Its `-e` is a file extension, not a pattern. */
const checkFd = (program: string, args: Word[], cwd: Location): UnboundedSearch | undefined => {
  const parsed = parseArgs(args, FD_TAKES_VALUE, FD_EXEC_OPTIONS);
  if (hasAny(parsed, ['h', 'help', 'V', 'version'])) return;

  const base = valuesOf(parsed, ['C', 'base-directory']).at(-1);
  const from = base ? locate(base, cwd) : cwd;
  const roots = [...parsed.positionals.slice(1), ...valuesOf(parsed, ['search-path'])];
  if (roots.length === 0) roots.push(CURRENT_DIRECTORY);

  const broad = roots.find((root) => locate(root, from) === 'broad');
  if (!broad) return;
  const root = base && isWholeDirectory(broad.text) ? base : broad;
  return { program, reason: 'broad-root', root: root.text };
};

const nextLocation = (args: Word[], current: Location, context: ShellContext): Location => {
  const target = args.find((word) => !word.text.startsWith('-'));
  if (!target) return 'broad';
  if (isBroadPath(target)) return 'broad';
  if (isSameDirectory(target.text, context.workingDirectory)) return 'bounded';
  if (target.text === '.' || target.text === './') return current;
  // `cd ..` from a bounded directory may climb anywhere; stay conservative and
  // keep judging by the directory as bounded — only explicit home/root counts.
  return 'bounded';
};

const MAX_NESTING = 3;

const scan = (
  command: string,
  context: ShellContext,
  depth: number,
): UnboundedSearch | undefined => {
  let cwd = context.base;

  for (const { hasInput, words: segment } of splitSegments(tokenize(command))) {
    const words = unwrap(segment);
    if (words.length === 0) continue;
    const program = programName(words[0]);
    const args = words.slice(1);

    if (program === 'cd' || program === 'pushd') {
      cwd = nextLocation(args, cwd, context);
      continue;
    }

    if (SHELLS.has(program) && depth < MAX_NESTING) {
      const flagAt = args.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word.text));
      const script = flagAt === -1 ? undefined : args[flagAt + 1];
      if (script) {
        const found = scan(script.text, { ...context, base: cwd }, depth + 1);
        if (found) return found;
      }
      continue;
    }

    let found: UnboundedSearch | undefined;
    if (program === 'find' || program === 'gfind') found = checkFind(args, cwd);
    else if (['grep', 'egrep', 'fgrep', 'ggrep', 'rgrep'].includes(program))
      found = checkGrep(program, args, cwd, context.workingDirectory);
    else if (program === 'rg' || program === 'ag')
      found = checkContentSearch(program, args, cwd, hasInput);
    else if (program === 'fd' || program === 'fdfind') found = checkFd(program, args, cwd);
    if (found) return found;
  }
};

/**
 * The first home- or system-wide search in `command`, or `undefined` when it
 * has none. `workingDirectory` is the run's bound directory; without one a
 * relative search starts in the home folder.
 */
export const detectUnboundedSearch = (
  command: string,
  { workingDirectory }: { workingDirectory?: string } = {},
): UnboundedSearch | undefined =>
  scan(command, { base: locateWorkingDirectory(workingDirectory), workingDirectory }, 0);

export const buildUnboundedSearchResult = (
  search: UnboundedSearch,
  { workingDirectory }: { workingDirectory?: string } = {},
): { content: string; error: { code: string; message: string }; success: false } => {
  const where =
    workingDirectory && locateWorkingDirectory(workingDirectory) === 'bounded'
      ? `The working directory is ${workingDirectory}; search inside it.`
      : `${
          workingDirectory
            ? `The working directory is ${workingDirectory}, which is too broad to search as a whole.`
            : 'This run has no working directory.'
        } Do not scan the home folder to find a project: name a specific directory, or ask the user which directory to use.`;
  const problem =
    search.reason === 'broad-root'
      ? `\`${search.program}\` from \`${search.root}\` walks the whole home folder or file system, which takes minutes.`
      : `\`${search.program}\` over \`${search.root}\` without --exclude-dir descends into node_modules, .git and build output, which takes minutes in a project.`;
  const message = [
    `Command not run: ${problem}`,
    where,
    'Use grepContent, globFiles or searchFiles with a scope inside the project, or limit the shell command to a specific directory and skip heavy folders (e.g. `grep -rn --exclude-dir={node_modules,.git,.next,dist} PATTERN src`, or `rg PATTERN dir`, which honours .gitignore).',
  ].join(' ');

  return {
    content: message,
    error: { code: UNBOUNDED_SEARCH_ERROR_CODE, message },
    success: false,
  };
};
