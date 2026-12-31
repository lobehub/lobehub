// ─── Shell Types ───

export interface RunCommandParams {
  command: string;
  cwd?: string;
  description?: string;
  env?: Record<string, string>;
  /**
   * Return early once the command has written nothing for this long while
   * still running (ms). Catches a command stuck on a prompt the caller could
   * not foresee. `0` disables it; see `DEFAULT_RUN_COMMAND_IDLE_TIMEOUT_MS`.
   */
  idle_timeout?: number;
  run_in_background?: boolean;
  /**
   * Maximum time to wait for this observation before returning.
   * Does not kill the process when the timeout elapses.
   */
  timeout?: number;
}

export interface RunCommandResult {
  /** Read position after this observation; pass it as `since` to read only newer output. */
  cursor?: string;
  duration_ms?: number;
  error?: string;
  /**
   * Present only after the command has exited *normally*.
   * `0` means success, non-zero means the command finished with an error.
   * Absent while the command runs — but also when it was killed by a signal or
   * never spawned, so it cannot stand in for liveness. Read `running`.
   */
  exit_code?: number;
  /**
   * The wait ended because the still-running command wrote nothing for
   * `idle_timeout` — it may be waiting for input.
   */
  idle?: boolean;
  output?: string;
  output_files?: {
    stderr: { path: string; size: number; truncated: boolean };
    stdout: { path: string; size: number; truncated: boolean };
  };
  /**
   * Whether the command was still executing when the wait window closed.
   * Absent for a `run_in_background` start, which returns before observing.
   */
  running?: boolean;
  /**
   * Whether this command was actually confined by the device sandbox.
   *
   * Reports what HAPPENED, not what was configured. The picker's chip shows the
   * user's intent, and intent is not proof: the flag has to survive every layer
   * between the config and the spawn, and a run that lost it on the way would
   * otherwise look identical to a fenced one. A security guarantee nobody can
   * observe is a guarantee nobody should trust — so an unfenced run says so.
   *
   * Absent on a request that never asked for a sandbox.
   */
  sandboxed?: boolean;
  /**
   * Session identifier. Present for background commands and foreground commands
   * that can be resumed with `getCommandOutput`.
   */
  shell_id?: string;
  /** The signal that terminated the command, when one did (POSIX). */
  signal?: string;
  stderr?: string;
  stdout?: string;
  /**
   * True when the command/session request completed successfully.
   * Use `running` to determine whether the underlying command has finished.
   */
  success: boolean;
}

export interface GetCommandOutputParams {
  filter?: string;
  /** See {@link RunCommandParams.idle_timeout}. Off unless given. */
  idle_timeout?: number;
  shell_id: string;
  /**
   * A `cursor` from an earlier `runCommand` / `getCommandOutput` result: only
   * output written after it is returned.
   */
  since?: string;
  /**
   * Maximum time to wait for this observation before returning.
   * Does not kill the process when the timeout elapses.
   */
  timeout?: number;
  /**
   * Regex: stop waiting as soon as new output (after `since`, or after this
   * call started) has a line matching it — e.g. a dev server's `ready`.
   */
  wait_for?: string;
}

export interface GetCommandOutputResult {
  /** Read position after this observation; pass it as `since` next time. */
  cursor?: string;
  /**
   * Time in milliseconds from command start to this observation.
   * For running commands, this is elapsed time at observation time.
   * For completed commands, this is the final duration.
   */
  duration_ms?: number;
  error?: string;
  /**
   * Present only after the command has exited *normally*.
   * `0` means success, non-zero means the command finished with an error.
   * Absent while the command runs — but also when it was killed by a signal or
   * never spawned, so it cannot stand in for liveness. Read `running`.
   */
  exit_code?: number;
  /** See {@link RunCommandResult.idle}. */
  idle?: boolean;
  /** The wait ended because new output matched `wait_for`. */
  matched?: boolean;
  output: string;
  output_files?: {
    stderr: { path: string; size: number; truncated: boolean };
    stdout: { path: string; size: number; truncated: boolean };
  };
  /**
   * Whether the command was still executing when this observation was taken.
   * The authoritative liveness signal: the three ways a command can be finished
   * (exited, signalled, failed to spawn) do not share a single field, and only
   * this side can see all of them.
   */
  running: boolean;
  /** The signal that terminated the command, when one did (POSIX). */
  signal?: string;
  stderr: string;
  stdout: string;
  /**
   * True when the output request completed successfully.
   * Use `running` to determine whether the underlying command has finished.
   */
  success: boolean;
}

export interface KillCommandParams {
  shell_id: string;
}

export interface KillCommandResult {
  error?: string;
  success: boolean;
}

// ─── File Types ───

export interface ReadFileParams {
  /**
   * Working directory a relative `path` is resolved against (the device-bound
   * directory, injected by the runtime). Absolute paths ignore it; absent → the
   * process cwd, as before.
   */
  cwd?: string;
  fullContent?: boolean;
  loc?: [number, number];
  path: string;
}

export interface ReadFileResult {
  charCount: number;
  content: string;
  createdTime: Date;
  filename: string;
  fileType: string;
  lineCount: number;
  /** Number of returned lines truncated because they exceeded the per-line character cap. */
  linesTruncated?: number;
  loc: [number, number];
  modifiedTime: Date;
  totalCharCount: number;
  totalLineCount: number;
  /** True when the returned content was truncated because it exceeded the total character cap. */
  truncated?: boolean;
}

/** Durable reference to an image uploaded to file storage. */
export interface UploadedImageRecord {
  id: string;
  url: string;
}

/**
 * {@link ReadFileResult} for an image path. The bytes are uploaded to file
 * storage instead of being read as text, so a vision model can see the image.
 */
export interface ReadImageFileResult extends ReadFileResult {
  /** File record id of the uploaded image; absent when the upload failed. */
  imageFileId?: string;
  /** Durable URL of the uploaded image; absent when the upload failed. */
  imageUrl?: string;
  isImage: true;
}

export interface WriteFileParams {
  content: string;
  /** Working directory a relative `path` resolves against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  path: string;
}

export interface WriteFileResult {
  error?: string;
  success: boolean;
}

export interface EditFileParams {
  /** Working directory a relative `file_path` resolves against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  file_path: string;
  new_string: string;
  old_string: string;
  replace_all?: boolean;
}

export interface EditFileResult {
  diffText?: string;
  error?: string;
  linesAdded?: number;
  linesDeleted?: number;
  replacements: number;
  success: boolean;
}

export interface ListFilesParams {
  /** Working directory a relative `path` resolves against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  limit?: number;
  path: string;
  sortBy?: 'createdTime' | 'modifiedTime' | 'name' | 'size';
  sortOrder?: 'asc' | 'desc';
}

export interface FileEntry {
  createdTime: Date;
  isDirectory: boolean;
  lastAccessTime: Date;
  modifiedTime: Date;
  name: string;
  path: string;
  size: number;
  type: string;
}

export interface ListFilesResult {
  files: FileEntry[];
  totalCount: number;
}

export interface GlobFilesParams {
  /** Legacy alias for `scope`. Honored when set; prefer `scope` for new callers. */
  cwd?: string;
  /** Maximum number of results to collect. When omitted, callers may apply their own default. */
  limit?: number;
  pattern: string;
  /** Working directory scope. When `pattern` is relative, it is joined with this scope. Defaults to the current working directory. */
  scope?: string;
}

export interface GlobFilesResult {
  /** Search engine used: 'fd' | 'find' | 'fast-glob' */
  engine?: string;
  error?: string;
  files: string[];
  /** Diagnostic note returned when the engine had to adjust behavior, e.g. auto-enabling hidden-file matching. */
  hint?: string;
  success: boolean;
  total_files: number;
}

export interface FileResult {
  contentType?: string;
  createdTime: Date;
  /** Search engine used to find this file (e.g. 'mdfind', 'fd', 'find', 'fast-glob'). */
  engine?: string;
  isDirectory: boolean;
  lastAccessTime: Date;
  /** Engine-specific metadata (e.g. Spotlight attributes). */
  metadata?: Record<string, unknown>;
  modifiedTime: Date;
  name: string;
  path: string;
  size: number;
  type: string;
}

export interface SearchFilesParams {
  contentContains?: string;
  createdAfter?: Date;
  createdBefore?: Date;
  detailed?: boolean;
  /** Legacy alias for `onlyIn`. */
  directory?: string;
  exclude?: string[];
  fileTypes?: string[];
  keywords: string;
  limit?: number;
  liveUpdate?: boolean;
  modifiedAfter?: Date;
  modifiedBefore?: Date;
  onlyIn?: string;
  sortBy?: 'date' | 'name' | 'size';
  sortDirection?: 'asc' | 'desc';
}

/**
 * Lightweight search result for the thin wrapper API ({@link searchLocalFiles}).
 * The factory-based API ({@link createFileSearchModule}) returns the richer
 * {@link FileResult} instead.
 */
export interface SearchFilesResult {
  createdTime?: Date;
  isDirectory?: boolean;
  lastAccessTime?: Date;
  modifiedTime?: Date;
  name: string;
  path: string;
  size?: number;
  type?: string;
}

/** Alias for {@link SearchFilesParams} kept for the legacy `SearchOptions` import path. */
export type SearchOptions = SearchFilesParams;

export interface MoveFileItem {
  newPath: string;
  oldPath: string;
}

export interface MoveFilesParams {
  /**
   * Working directory each item's relative `oldPath`/`newPath` resolves against.
   * See {@link ReadFileParams.cwd}.
   */
  cwd?: string;
  items: MoveFileItem[];
}

export interface MoveFileResultItem {
  error?: string;
  newPath?: string;
  sourcePath: string;
  success: boolean;
}

export interface RenameFileParams {
  newName: string;
  path: string;
}

export interface RenameFileResult {
  error?: string;
  newPath: string;
  success: boolean;
}

export interface CreateFileParams {
  /** Initial content. Defaults to an empty file. */
  content?: string;
  /** Working directory a relative `path` resolves against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  path: string;
}

export interface CreateDirectoryParams {
  /** Working directory a relative `path` resolves against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  path: string;
}

/** Result of creating one new file or directory. Never overwrites: an existing entry fails. */
export interface CreateEntryResult {
  error?: string;
  /** The resolved absolute path of the entry that was (or would have been) created. */
  path: string;
  success: boolean;
}

export interface CopyFileItem {
  sourcePath: string;
  /**
   * Where the copy lands. Omit it to duplicate next to the source under a
   * Finder-style free name (`name copy.ext`, `name copy 2.ext`, …).
   */
  targetPath?: string;
}

export interface CopyFilesParams {
  /** Working directory each item's relative paths resolve against. See {@link ReadFileParams.cwd}. */
  cwd?: string;
  items: CopyFileItem[];
}

export interface CopyFileResultItem {
  error?: string;
  sourcePath: string;
  success: boolean;
  /** The path the copy was written to, when it succeeded. */
  targetPath?: string;
}

export interface GrepContentParams {
  '-A'?: number;
  '-B'?: number;
  '-C'?: number;
  '-i'?: boolean;
  '-n'?: boolean;
  /** Legacy alias for `scope`. */
  'cwd'?: string;
  /** Legacy alias for `glob`. Set this for the simple wrapper API. */
  'filePattern'?: string;
  /** ripgrep-style glob filter on file paths. */
  'glob'?: string;
  'head_limit'?: number;
  'multiline'?: boolean;
  'output_mode'?: 'content' | 'count' | 'files_with_matches';
  /** Legacy alias for `scope`. Takes precedence when set; prefer `scope`. */
  'path'?: string;
  'pattern': string;
  /** Working directory scope. Limits the search to this directory. Defaults to `process.cwd()`. */
  'scope'?: string;
  /** Preferred search tool: 'rg' | 'ag' | 'grep' */
  'tool'?: 'ag' | 'grep' | 'rg';
  'type'?: string;
}

export interface GrepContentResult {
  /** Search engine used: 'rg' | 'ag' | 'grep' | 'nodejs' */
  engine?: string;
  error?: string;
  /** Diagnostic note returned when the engine had to adjust behavior, e.g. auto-enabling hidden-file matching. */
  hint?: string;
  /**
   * Match payload. For the simple wrapper API this is the raw rg --json
   * objects; for the factory-based API it's an array of string lines whose
   * format depends on `output_mode`.
   */
  matches: any[];
  success: boolean;
  total_matches: number;
}
