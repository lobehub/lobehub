import type {
  BaseFileSearch,
  GlobFilesParams,
  SearchFilesParams,
} from '@lobechat/local-file-shell';
import { createFileSearchModule } from '@lobechat/local-file-shell';
import { moveLocalFiles, withDeviceDirectory } from '@lobechat/local-file-shell/file';
import { type ILocalSystemService, LocalSystemExecutionRuntime } from '@lobechat/tool-runtime';

import { CLI_DISPLAY_NAME } from '../constants/identity';
import {
  editLocalFile,
  grepContent,
  type ImageUploader,
  listLocalFiles,
  readLocalFile,
  writeLocalFile,
} from './file';
import { getCommandOutput, killCommand, runCommand } from './shell';

/**
 * Output envelope produced by {@link runLocalSystemTool}. Mirrors
 * `@lobechat/types`' `BuiltinServerRuntimeOutput`: `content` is the formatted
 * prompt text fed to the LLM, while `state` carries the structured payload that
 * client renders consume as `pluginState`.
 */
export interface LocalSystemToolOutput {
  content: string;
  error?: unknown;
  state?: unknown;
  success: boolean;
}

/**
 * Stub for `ILocalSystemService` methods the CLI does not expose (batch read,
 * move, rename). These are never routed by {@link runLocalSystemTool}; the
 * interface just requires them, so we fail loudly if one is ever reached.
 */
const unsupported = (method: string) => (): Promise<never> =>
  Promise.reject(new Error(`${method} is not supported by the ${CLI_DISPLAY_NAME}`));

const DEFAULT_FILE_SEARCH_LIMIT = 100;

const fileSearch: BaseFileSearch = createFileSearchModule();

const normalizeLimit = (limit?: number) =>
  Number.isFinite(limit) && limit && limit > 0 ? Math.floor(limit) : DEFAULT_FILE_SEARCH_LIMIT;

const globLocalFiles = async (params: GlobFilesParams) =>
  fileSearch.glob({ ...params, limit: normalizeLimit(params.limit) });

const searchLocalFiles = async (params: SearchFilesParams) =>
  fileSearch.search({ ...params, limit: normalizeLimit(params.limit) });

/**
 * Adapter wiring the CLI's `@lobechat/local-file-shell` functions (file ops) and
 * shell wrappers (with the shared `ShellProcessManager`) into the shape the
 * runtime expects. The runtime denormalizes its camelCase params back to the
 * snake_case IPC shapes these functions consume — see `LocalSystemExecutionRuntime`.
 */
const localSystemService: ILocalSystemService = {
  editLocalFile,
  getCommandOutput,
  globFiles: globLocalFiles,
  grepContent,
  killCommand,
  listLocalFiles,
  moveLocalFiles: unsupported('moveLocalFiles'),
  readLocalFile,
  readLocalFiles: unsupported('readLocalFiles'),
  renameLocalFile: unsupported('renameLocalFile'),
  runCommand,
  searchLocalFiles,
  writeFile: writeLocalFile,
};

const createRuntime = (uploadImage?: ImageUploader, allowMove = false) =>
  new LocalSystemExecutionRuntime({
    ...localSystemService,
    ...(allowMove && { moveLocalFiles }),
    discoverAgentFiles: async (params) =>
      (await import('@lobechat/device-control')).discoverAgentFiles(params),
    readLocalFile: (params) => readLocalFile(params, uploadImage),
  });

const defaultRuntime = createRuntime();

export interface LocalSystemToolContext {
  /** Uploads images `readFile` returns, so vision models can see them. */
  uploadImage?: ImageUploader;
}

/**
 * Route file/shell tool calls through `LocalSystemExecutionRuntime` so the
 * result carries structured `state` (for client renders) and `content` is the
 * formatted prompt text — matching the desktop gateway path (PR #15114).
 *
 * The runtime's `executeToolCall` owns legacy alias normalization, IPC field
 * mapping, and cwd/scope forwarding — the server runtime injects the
 * device-bound `cwd`/`scope` into `args` before dispatch, and they now ride
 * through to the local-file-shell functions instead of being dropped.
 *
 * Returns `null` when `apiName` is not a local-system tool, so the caller can
 * fall back to CLI-only tools (platform agents).
 */
export async function runLocalSystemTool(
  apiName: string,
  args: Record<string, any>,
  { uploadImage }: LocalSystemToolContext = {},
): Promise<LocalSystemToolOutput | null> {
  // The uploader carries per-call credentials, so it gets its own runtime.
  const allowMove = apiName === 'moveFiles' && Object.hasOwn(args, '__loopDirectory');
  const runtime = uploadImage || allowMove ? createRuntime(uploadImage, allowMove) : defaultRuntime;

  // `trustArgsCwd` — args reach the CLI only after the server runtime has
  // stripped any inbound `cwd` and re-injected the device-bound one, so the
  // `cwd` in `args` here is server-controlled rather than model-chosen.
  return withDeviceDirectory(apiName, args, (checked) =>
    runtime.executeToolCall(apiName, checked, { trustArgsCwd: true }),
  );
}
