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
 * directory, or the home folder when the run has none (the device's fallback),
 * updated by `cd` segments earlier in the same command line.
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

const splitSegments = (tokens: Array<Word | string>): Word[][] => {
  const segments: Word[][] = [[]];
  for (const token of tokens) {
    if (typeof token === 'string') segments.push([]);
    else segments.at(-1)!.push(token);
  }
  return segments.map(withoutRedirections).filter((segment) => segment.length > 0);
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
  if (roots.length === 0) roots.push({ text: '.', tildeExpands: false });

  const maxDepthAt = args.findIndex((word) => word.text === '-maxdepth');
  const maxDepth = maxDepthAt === -1 ? undefined : Number(args[maxDepthAt + 1]?.text);
  if (maxDepth !== undefined && Number.isFinite(maxDepth) && maxDepth <= MAX_SHALLOW_FIND_DEPTH)
    return;

  const broad = roots.find((root) => locate(root, cwd) === 'broad');
  if (broad) return { program: 'find', reason: 'broad-root', root: broad.text };
};

/** grep options whose value is the next word when not attached. */
const GREP_OPTIONS_WITH_VALUE = new Set(['e', 'f', 'm', 'A', 'B', 'C', 'd', 'D']);

const checkGrep = (
  program: string,
  args: Word[],
  cwd: Location,
  workingDirectory?: string,
): UnboundedSearch | undefined => {
  let recursive = program === 'rgrep';
  let hasPatternOption = false;
  let excludesDirs = false;
  const positionals: Word[] = [];

  for (let index = 0; index < args.length; index++) {
    const { text } = args[index];
    if (text === '--') {
      positionals.push(...args.slice(index + 1));
      break;
    }
    if (text.startsWith('--')) {
      const [name, value] = text.slice(2).split('=', 2);
      if (name === 'recursive' || name === 'dereference-recursive') recursive = true;
      if (name === 'directories' && value === 'recurse') recursive = true;
      if (name === 'exclude-dir') excludesDirs = true;
      if (name === 'regexp' || name === 'file') hasPatternOption = true;
      if (
        value === undefined &&
        ['regexp', 'file', 'exclude-dir', 'include', 'exclude'].includes(name)
      )
        index++;
      continue;
    }
    if (text.startsWith('-') && text.length > 1) {
      const flags = text.slice(1);
      for (let at = 0; at < flags.length; at++) {
        const flag = flags[at];
        if (flag === 'r' || flag === 'R') recursive = true;
        if (GREP_OPTIONS_WITH_VALUE.has(flag)) {
          if (flag === 'e' || flag === 'f') hasPatternOption = true;
          const attached = flags.slice(at + 1);
          if (flag === 'd' && (attached || args[index + 1]?.text) === 'recurse') recursive = true;
          if (!attached) index++;
          break;
        }
      }
      continue;
    }
    positionals.push(args[index]);
  }

  if (!recursive) return;
  const roots = hasPatternOption ? positionals : positionals.slice(1);
  if (roots.length === 0) roots.push({ text: '.', tildeExpands: false });

  const label = `${program} -r`;
  const broad = roots.find((root) => locate(root, cwd) === 'broad');
  if (broad) return { program: label, reason: 'broad-root', root: broad.text };

  if (excludesDirs) return;
  const whole = roots.find(
    (root) => isWholeDirectory(root.text) || isSameDirectory(root.text, workingDirectory),
  );
  if (whole) return { program: label, reason: 'no-exclude', root: whole.text };
};

/** rg / fd / ag honour .gitignore, so only a home- or root-wide walk is refused. */
const checkIgnoreAwareSearch = (
  program: string,
  args: Word[],
  cwd: Location,
): UnboundedSearch | undefined => {
  const listsFiles = program === 'rg' && args.some((word) => word.text === '--files');
  const hasPatternOption = args.some((word) => /^(?:-e|--regexp|-f|--file)(?:=|$)/.test(word.text));
  const positionals = args.filter((word) => !word.text.startsWith('-'));
  const roots = listsFiles || hasPatternOption ? positionals : positionals.slice(1);
  if (roots.length === 0) roots.push({ text: '.', tildeExpands: false });

  const broad = roots.find((root) => locate(root, cwd) === 'broad');
  if (broad) return { program, reason: 'broad-root', root: broad.text };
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

  for (const segment of splitSegments(tokenize(command))) {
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
    else if (['rg', 'fd', 'fdfind', 'ag'].includes(program))
      found = checkIgnoreAwareSearch(program, args, cwd);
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
  scan(command, { base: workingDirectory ? 'bounded' : 'broad', workingDirectory }, 0);

export const buildUnboundedSearchResult = (
  search: UnboundedSearch,
  { workingDirectory }: { workingDirectory?: string } = {},
): { content: string; error: { code: string; message: string }; success: false } => {
  const where = workingDirectory
    ? `The working directory is ${workingDirectory}; search inside it.`
    : 'This run has no working directory. Do not scan the home folder to find a project: ask the user which directory to use.';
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
