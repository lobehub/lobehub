import type { SandboxCallToolResult } from '@lobechat/builtin-tool-cloud-sandbox';

/**
 * The file tools for a sandbox image without Python: small POSIX shell commands that work with
 * GNU coreutils and BusyBox, and the rest done here. Results have the shape of the Python scripts
 * in `onlyboxes.ts`.
 */

interface ShellOutput {
  exit_code?: number;
  stderr?: string;
  stdout?: string;
  stdout_truncated?: boolean;
}

export type ShellExec = (command: string) => Promise<ShellOutput>;

type Params = Record<string, unknown>;
type FileTool = (exec: ShellExec, params: Params) => Promise<Record<string, unknown>>;

/** Written and read in parts: a command and its output may only be so long. */
const WRITE_CHUNK_BYTES = 48 * 1024;
const READ_CHUNK_BYTES = 512 * 1024;

export const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** A path as an argument, which must not be taken for an option. */
const pathArg = (path: string) => shellQuote(path.startsWith('-') ? `./${path}` : path);

const text = (value: unknown) => (value === undefined || value === null ? '' : String(value));

const run = async (exec: ShellExec, command: string) => {
  const done = await exec(command);
  if (done.exit_code !== 0) {
    throw new Error(done.stderr?.trim() || done.stdout?.trim() || 'Onlyboxes command failed');
  }
  if (done.stdout_truncated) {
    throw new Error('The output is too long for the sandbox. Narrow the request.');
  }
  return done.stdout || '';
};

/** Base64 on the way, so that no byte of a name or a file is changed. */
const runBytes = async (exec: ShellExec, command: string) =>
  Buffer.from(await run(exec, `{ ${command}\n} | base64`), 'base64');

export const writeFileInShell = async (
  exec: ShellExec,
  {
    content,
    createDirectories,
    path,
  }: { content: string; createDirectories: boolean; path: string },
) => {
  const target = pathArg(path);
  const parent = path.replace(/\/*[^/]*\/*$/, '');
  const mkdir = createDirectories && parent ? `mkdir -p ${pathArg(parent)} && ` : '';
  await run(exec, `${mkdir}: > ${target}`);

  const bytes = Buffer.from(content);
  for (let offset = 0; offset < bytes.length; offset += WRITE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + WRITE_CHUNK_BYTES).toString('base64');
    await run(exec, `printf %s '${chunk}' | base64 -d >> ${target}`);
  }
  return bytes.length;
};

/** As Python reads text: invalid bytes replaced, every line ending a `\n`. */
const readText = async (exec: ShellExec, path: string) => {
  const target = pathArg(path);
  const check = `if [ ! -e ${target} ]; then echo "No such file: "${target} >&2; exit 1; elif [ ! -f ${target} ]; then echo "Not a file: "${target} >&2; exit 1; elif [ ! -r ${target} ]; then echo "Permission denied: "${target} >&2; exit 1; fi`;
  const parts: Buffer[] = [];
  for (let offset = 0; ; offset += READ_CHUNK_BYTES) {
    const part = Buffer.from(
      await run(
        exec,
        `${check}; tail -c +${offset + 1} ${target} | head -c ${READ_CHUNK_BYTES} | base64`,
      ),
      'base64',
    );
    parts.push(part);
    if (part.length < READ_CHUNK_BYTES) break;
  }
  return Buffer.concat(parts).toString('utf8').replaceAll(/\r\n?/g, '\n');
};

const readFile: FileTool = async (exec, params) => {
  const path = text(params.path);
  const content = await readText(exec, path);
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const start = typeof params.startLine === 'number' ? params.startLine : undefined;
  const end = typeof params.endLine === 'number' ? params.endLine : undefined;
  const selected = lines.slice(Math.max((start || 1) - 1, 0), end).join('');
  return {
    charCount: selected.length,
    content: selected,
    filename: path.split('/').pop(),
    totalCharCount: content.length,
    totalLineCount: lines.length,
  };
};

const editFile: FileTool = async (exec, params) => {
  const path = text(params.path);
  const search = text(params.search);
  const replace = text(params.replace);
  const content = await readText(exec, path);
  const parts = search ? content.split(search) : [content];
  const count = parts.length - 1;
  if (count === 0) return { error: 'search text not found', replacements: 0, success: false };

  const next = params.all ? parts.join(replace) : parts[0] + replace + parts.slice(1).join(search);
  await writeFileInShell(exec, { content: next, createDirectories: false, path });
  const newlines = (value: string) => value.split('\n').length - 1;
  return {
    linesAdded: newlines(replace),
    linesDeleted: newlines(search),
    replacements: params.all ? count : 1,
    success: true,
  };
};

/** `size  mtime  type  path`, with tabs in between. Links are followed, as the Python scripts do. */
const STAT = `stat -L -c '%s\t%Y\t%F\t%n'`;

const parseStats = (output: Buffer) =>
  output
    .toString('utf8')
    .split('\n')
    .flatMap((line) => {
      const [, size, mtime, type, path] = /^(\d+)\t(\d+)\t([^\t]*)\t(.+)$/.exec(line) ?? [];
      if (!path) return [];
      return [
        {
          isDirectory: type === 'directory',
          mtime: Number(mtime),
          name: path.split('/').pop()!,
          path,
          size: Number(size),
        },
      ];
    });

const listFiles: FileTool = async (exec, params) => {
  const directory = pathArg(text(params.directoryPath) || '.');
  await run(
    exec,
    `[ -d ${directory} ] || { echo "No such directory: "${directory} >&2; exit 1; }; [ -r ${directory} ] || { echo "Permission denied: "${directory} >&2; exit 1; }`,
  );
  const files = parseStats(
    await runBytes(
      exec,
      `find -H ${directory} -mindepth 1 -maxdepth 1 -exec ${STAT} {} + 2>/dev/null`,
    ),
  );
  return { files, totalCount: files.length };
};

const searchFiles: FileTool = async (exec, params) => {
  const directory = pathArg(text(params.directory) || '.');
  const keywords = text(params.keywords || params.keyword)
    .split(/\s+/)
    .filter(Boolean);
  const types = [params.fileTypes || params.fileType || []]
    .flat()
    .map((type) => text(type).trim())
    .filter(Boolean)
    .map((type) => (type.startsWith('.') ? type : `.${type}`));
  const time = (value: unknown) => {
    const ms = value ? Date.parse(text(value)) : Number.NaN;
    return Number.isNaN(ms) ? undefined : ms / 1000;
  };
  const [after, before] = [time(params.modifiedAfter), time(params.modifiedBefore)];
  const contains = text(params.contentContains);
  // grep takes each line for a pattern of its own
  if (contains.includes('\n')) {
    throw new Error('contentContains has to be a single line in a sandbox without Python.');
  }

  const found = `find -H ${directory} ! -type d`;
  const command = contains
    ? `${found} -exec grep -lF -e ${shellQuote(contains)} {} + 2>/dev/null | while IFS= read -r file; do ${STAT} "$file" 2>/dev/null; done`
    : `${found} -exec ${STAT} {} + 2>/dev/null`;
  const results = parseStats(await runBytes(exec, command))
    .filter(
      ({ isDirectory, mtime, name }) =>
        !isDirectory &&
        keywords.every((keyword) => name.includes(keyword)) &&
        (types.length === 0 || types.some((type) => name.endsWith(type))) &&
        (after === undefined || mtime >= after) &&
        (before === undefined || mtime <= before),
    )
    .map(({ mtime, name, path, size }) => ({ mtime, name, path, size }));

  const order = params.sortDirection === 'desc' ? -1 : 1;
  results.sort((a, b) => {
    if (params.sortBy === 'size') return order * (a.size - b.size);
    if (params.sortBy === 'date') return order * (a.mtime - b.mtime);
    return order * (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  const limit = typeof params.limit === 'number' && params.limit > 0 ? params.limit : undefined;
  return { results: results.slice(0, limit), totalCount: results.length };
};

const moveFiles: FileTool = async (exec, params) => {
  const results: Record<string, unknown>[] = [];
  const operations = Array.isArray(params.operations) ? (params.operations as Params[]) : [];
  for (const { destination, source } of operations) {
    const from = text(source);
    const name = from.replace(/\/+$/, '').split('/').pop() || '';
    const into = pathArg(`${text(destination).replace(/\/+$/, '')}/${name}`);
    const to = pathArg(text(destination));
    try {
      // into a directory nothing is replaced
      await run(
        exec,
        `if [ -d ${to} ] && [ -e ${into} ]; then echo "Destination already exists: "${into} >&2; exit 1; fi; mv -f ${pathArg(from)} ${to}`,
      );
      results.push({ destination, source, success: true });
    } catch (error) {
      results.push({ destination, error: (error as Error).message, source, success: false });
    }
  }
  return { results, successCount: results.filter((result) => result.success).length };
};

/** The pattern for `grep -E`, where it means the same there. */
const extendedPattern = (pattern: string) => {
  // in brackets a backslash stands for itself there
  if (/\[[^\]]*\\/.test(pattern)) return;
  const portable = pattern.replaceAll(/\\(.)/g, (all, char) => (char === 'd' ? '[0-9]' : all));
  return /\(\?|\\[ac-rt-vx-z0-9]|[*+?}][?+]/i.test(portable) ? undefined : portable;
};

const grepContent: FileTool = async (exec, params) => {
  const directory = pathArg(text(params.directory) || '.');
  const pattern = text(params.pattern);
  const depth = params.recursive === false ? '-maxdepth 1 ' : '';
  const works = (flag: string, value: string) =>
    `printf '' | grep ${flag} -e ${shellQuote(value)} >/dev/null 2>&1; [ $? -le 1 ]`;
  const extended = extendedPattern(pattern);
  // Perl's patterns are closest to Python's; BusyBox has none
  const choose = [
    `if ${works('-P', pattern)}; then flag=-P; pattern=${shellQuote(pattern)}`,
    ...(extended === undefined
      ? []
      : [
          `elif ${works('-E', extended)} && printf 'a b' | grep -qE '^\\w\\sb\\b'; then flag=-E; pattern=${shellQuote(extended)}`,
        ]),
    `else echo 'The grep in this sandbox does not support this pattern. Use a simpler one.' >&2; exit 1; fi`,
  ].join('; ');
  // the path on a line of its own: a name may hold a colon, and only a match starts with a digit
  const each = `flag=$1; pattern=$2; shift 2; for file; do [ -f "$file" ] || continue; found=$(grep -n "$flag" -e "$pattern" "$file" 2>/dev/null) && printf 'F%s\\n%s\\n' "$file" "$found"; done`;
  const output = await run(
    exec,
    `export LC_ALL=C.UTF-8; ${choose}; find -H ${directory} ${depth}! -type d -name ${shellQuote(text(params.filePattern) || '*')} -exec sh -c ${shellQuote(each)} sh "$flag" "$pattern" {} + 2>/dev/null | base64`,
  );

  const matches: { line: string; lineNumber: number; path: string }[] = [];
  let path = '';
  for (const line of Buffer.from(output, 'base64').toString('utf8').split('\n')) {
    if (line.startsWith('F')) path = line.slice(1);
    const [, lineNumber, found] = /^(\d+):(.*)$/s.exec(line) ?? [];
    if (lineNumber)
      matches.push({ line: found.replace(/\r$/, ''), lineNumber: Number(lineNumber), path });
  }
  return { matches, totalMatches: matches.length };
};

const escapeRegExp = (value: string) => value.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&');

/** One part of a path in Python's `glob`: hidden names only where the pattern starts with a dot. */
const segmentPattern = (segment: string) => {
  const body = segment.replaceAll(/\[(!?)(\]?[^\]]*)\]|\*+|\?|[^*?[]+|\[/g, (part, not, set) => {
    if (set !== undefined) return `[${not ? '^' : ''}${set.replaceAll(/[\\\]^[]/g, '\\$&')}]`;
    if (part.startsWith('*')) return '[^/]*';
    return part === '?' ? '[^/]' : escapeRegExp(part);
  });
  return segment.startsWith('.') ? body : `(?!\\.)${body}`;
};

const globFiles: FileTool = async (exec, params) => {
  const pattern = text(params.pattern) || '*';
  const directory = text(params.directory) || '.';
  const full = pattern.startsWith('/') ? pattern : `${directory.replace(/\/+$/, '')}/${pattern}`;
  const segments = full.split('/').filter((segment, index) => segment || index === 0);
  // what is the same for all matches is where the search starts
  const magic = segments.findIndex((segment) => /[*?[]/.test(segment));
  const fixed = magic === -1 ? segments.length - 1 : magic;
  const root = segments.slice(0, fixed).join('/') || (full.startsWith('/') ? '/' : '.');
  const rest = segments.slice(fixed);
  const hidden = '(?:(?!\\.)[^/]+/)*';
  const matcher = new RegExp(
    `^${rest
      .map((segment, index) => {
        const last = index === rest.length - 1;
        if (segment === '**') return last ? `${hidden}(?!\\.)[^/]+` : hidden;
        return segmentPattern(segment) + (last ? '' : '/');
      })
      .join('')}$`,
  );

  const depth = rest.includes('**') ? '' : ` -maxdepth ${rest.length}`;
  const output = await runBytes(
    exec,
    `find -L ${pathArg(root)} -mindepth 1${depth} -print 2>/dev/null`,
  );
  const files = output
    .toString('utf8')
    .split('\n')
    .filter((path) => path && matcher.test(path.slice(root.length).replace(/^\/+/, '')));
  return { files, totalCount: files.length };
};

export const shellFileTools = {
  editFile,
  globFiles,
  grepContent,
  listFiles,
  moveFiles,
  readFile,
  searchFiles,
} satisfies Record<string, FileTool>;

export type ShellFileTool = keyof typeof shellFileTools;

export const runShellFileTool = async (
  exec: ShellExec,
  tool: ShellFileTool,
  params: Params,
): Promise<SandboxCallToolResult> => {
  try {
    const result = await shellFileTools[tool](exec, params);
    if (result.success === false) {
      return { error: { message: String(result.error) }, result, success: false };
    }
    return { result, success: true };
  } catch (error) {
    return { error: { message: (error as Error).message }, result: null, success: false };
  }
};
