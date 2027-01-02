export const DEFAULT_READ_LIMIT_LINES = 500;
export const DEFAULT_DIRECTORY_LIMIT = 200;
export const MAX_DIRECTORY_LIMIT = 1000;
export const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_COPY_BYTES = 25 * 1024 * 1024;

export interface RemoteDirectoryEntry {
  kind: 'dir' | 'file' | 'other' | 'symlink';
  name: string;
  size?: number;
}

const formatEntryByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const sortDirectoryEntries = (entries: RemoteDirectoryEntry[]): RemoteDirectoryEntry[] =>
  [...entries].sort((a, b) => {
    const aIsDir = a.kind === 'dir' ? 0 : 1;
    const bIsDir = b.kind === 'dir' ? 0 : 1;
    if (aIsDir !== bIsDir) return aIsDir - bIsDir;
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return 0;
  });

export const formatDirectoryListing = (entries: RemoteDirectoryEntry[], totalEntries: number) => {
  if (totalEntries === 0) return '(empty directory)\n';
  const lines = entries.map((entry) => {
    if (entry.kind === 'dir') return `${entry.name}/`;
    if (entry.kind === 'symlink') return `${entry.name}@`;
    if (entry.kind === 'file' && entry.size !== undefined) {
      return `${entry.name} (${formatEntryByteSize(entry.size)})`;
    }
    return entry.name;
  });
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
};

export interface FormattedDirectorySlice {
  content: string;
  entries: RemoteDirectoryEntry[];
  totalEntries: number;
  truncated: boolean;
}

export const formatDirectoryEntries = (
  rawEntries: RemoteDirectoryEntry[],
  options: { limit?: number; offset?: number } = {},
): FormattedDirectorySlice => {
  const sorted = sortDirectoryEntries(rawEntries);
  const totalEntries = sorted.length;
  const startIdx = Math.max(0, (options.offset ?? 1) - 1);
  const limit = Math.min(
    MAX_DIRECTORY_LIMIT,
    Math.max(1, options.limit ?? DEFAULT_DIRECTORY_LIMIT),
  );
  const entries = sorted.slice(startIdx, startIdx + limit);
  const truncated = startIdx + entries.length < totalEntries;
  return {
    content: formatDirectoryListing(entries, totalEntries),
    entries,
    totalEntries,
    truncated,
  };
};

export const isBinaryBuffer = (bytes: Uint8Array): boolean => {
  const sampleLength = Math.min(bytes.length, 8192);
  for (let i = 0; i < sampleLength; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
};

export interface FormattedTextSlice {
  content: string;
  endLine: number;
  startLine: number;
  totalLines: number;
  truncated: boolean;
}

export const formatTextLines = (
  text: string,
  options: { limit?: number; offset?: number; raw?: boolean } = {},
): FormattedTextSlice => {
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  // Drop trailing empty element from final newline so line count matches `wc -l`.
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();
  const totalLines = lines.length;
  const startLine = Math.max(1, options.offset ?? 1);
  const limit = Math.max(1, options.limit ?? DEFAULT_READ_LIMIT_LINES);
  const startIdx = startLine - 1;
  const slice = lines.slice(startIdx, startIdx + limit);
  const endLine = slice.length > 0 ? startLine + slice.length - 1 : startLine - 1;
  const truncated = startIdx + slice.length < totalLines;

  if (options.raw) {
    return {
      content: slice.join('\n') + (slice.length > 0 ? '\n' : ''),
      endLine,
      startLine,
      totalLines,
      truncated,
    };
  }

  const width = Math.max(4, String(endLine).length);
  const numbered = slice.map((line, i) => `${String(startLine + i).padStart(width, ' ')}| ${line}`);
  return {
    content: numbered.join('\n') + (numbered.length > 0 ? '\n' : ''),
    endLine,
    startLine,
    totalLines,
    truncated,
  };
};

/**
 * Produces a standard unified diff with 3 context lines for `before` -> `after`.
 * Uses prefix/suffix trimming + DP LCS on changed regions so typical single-file
 * edits stay fast and dependency-free.
 */
export const buildUnifiedDiff = (
  filePath: string,
  before: string,
  after: string,
  contextLines = 3,
): string => {
  if (before === after) return '';
  const splitLines = (s: string) => {
    if (!s) return [];
    const arr = s.split('\n');
    if (arr.at(-1) === '') arr.pop();
    return arr;
  };
  const a = splitLines(before);
  const b = splitLines(after);

  // Trim identical prefix & suffix to keep LCS table tiny for localized edits.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  type Op = { kind: ' ' | '+' | '-'; line: string; newIdx: number; oldIdx: number };
  const ops: Op[] = [];

  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: ' ', line: a[i]!, newIdx: i + 1, oldIdx: i + 1 });
  }

  // Use DP LCS when middle section is small enough; otherwise emit coarse block diff.
  if (aMid.length * bMid.length <= 250_000) {
    const m = aMid.length;
    const n = bMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i]![j] =
          aMid[i] === bMid[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: ' ', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        i += 1;
      } else {
        ops.push({ kind: '+', line: bMid[j]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: '+', line: bMid[j]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
      j += 1;
    }
  } else {
    for (let i = 0; i < aMid.length; i += 1) {
      ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + 1, oldIdx: prefix + i + 1 });
    }
    for (let j = 0; j < bMid.length; j += 1) {
      ops.push({
        kind: '+',
        line: bMid[j]!,
        newIdx: prefix + j + 1,
        oldIdx: prefix + aMid.length + 1,
      });
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldLine = a.length - suffix + s;
    const newLine = b.length - suffix + s;
    ops.push({ kind: ' ', line: a[oldLine]!, newIdx: newLine + 1, oldIdx: oldLine + 1 });
  }

  // Group changed ops into hunks with `contextLines` of surrounding context.
  const changedIndices = ops
    .map((op, idx) => (op.kind === ' ' ? -1 : idx))
    .filter((idx) => idx >= 0);
  if (changedIndices.length === 0) return '';

  const ranges: Array<[number, number]> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end + 1);
    const oldCount = slice.filter((o) => o.kind !== '+').length;
    const newCount = slice.filter((o) => o.kind !== '-').length;
    const firstOld = slice.find((o) => o.kind !== '+')?.oldIdx ?? slice[0]!.oldIdx;
    const firstNew = slice.find((o) => o.kind !== '-')?.newIdx ?? slice[0]!.newIdx;
    const oldStart = oldCount === 0 ? Math.max(0, firstOld - 1) : firstOld;
    const newStart = newCount === 0 ? Math.max(0, firstNew - 1) : firstNew;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      out.push(`${op.kind}${op.line}`);
    }
  }
  return `${out.join('\n')}\n`;
};

export const findMatchLineNumbers = (content: string, needle: string): number[] => {
  const lines: number[] = [];
  let idx = content.indexOf(needle);
  while (idx !== -1) {
    let line = 1;
    for (let i = 0; i < idx; i += 1) {
      if (content.charCodeAt(i) === 10) line += 1;
    }
    lines.push(line);
    idx = content.indexOf(needle, idx + Math.max(1, needle.length));
  }
  return lines;
};

export interface AppliedExactEdit {
  after: string;
  diff: string;
  replacements: number;
}

/**
 * Applies an exact search-and-replace edit to `before` and computes its unified diff.
 * Shared by Brain-side fallback (`RemoteFs`) and Hand-side 1-RTT `FsAtomicEdit`.
 */
export const applyExactEdit = (
  displayPath: string,
  before: string,
  options: { newString: string; oldString: string; replaceAll?: boolean },
): AppliedExactEdit => {
  if (options.oldString.length === 0) {
    throw new Error(
      '`old` text cannot be empty. Use `lh device write` to create or replace a file.',
    );
  }
  if (options.oldString === options.newString) {
    throw new Error('`old` and `new` text are identical; nothing to edit.');
  }

  const matchLines = findMatchLineNumbers(before, options.oldString);
  if (matchLines.length === 0) {
    throw new Error(`No match found for \`old\` text in "${displayPath}".`);
  }
  if (matchLines.length > 1 && !options.replaceAll) {
    throw new Error(
      `Found ${matchLines.length} matches in "${displayPath}" (at lines ${matchLines.join(', ')}). Provide more surrounding context or pass --all to replace every occurrence.`,
    );
  }

  const after = options.replaceAll
    ? before.split(options.oldString).join(options.newString)
    : before.replace(options.oldString, () => options.newString);

  return {
    after,
    diff: buildUnifiedDiff(displayPath, before, after),
    replacements: options.replaceAll ? matchLines.length : 1,
  };
};
