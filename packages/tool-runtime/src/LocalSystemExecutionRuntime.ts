import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import { extractCommandFileTargets } from './commandFileTargets';
import { ComputerRuntime } from './ComputerRuntime';
import { resolveArgsWithScope, resolvePathWithScope } from './pathScope';
import type {
  ExecuteCodeLanguage,
  ExecuteCodeParams,
  ExecuteCodeState,
  RunCommandState,
  ServiceResult,
} from './types';

/**
 * Service interface for local system operations.
 * Abstracts the Electron IPC layer so the runtime is testable and decoupled.
 */
export interface ILocalSystemService {
  /**
   * Find the agent files (`AGENTS.md`, project skills) that apply where a file
   * tool just worked. Optional: a client without it never answers an
   * {@link AGENT_FILE_SCAN_ARG} request, which the server reads as "nothing found".
   */
  discoverAgentFiles?: (params: {
    cwd?: string;
    knownDirs?: string[];
    path: string;
    root: string;
  }) => Promise<unknown>;
  editLocalFile: (params: any) => Promise<any>;
  getCommandOutput: (params: any) => Promise<any>;
  globFiles: (params: any) => Promise<any>;
  grepContent: (params: any) => Promise<any>;
  killCommand: (params: any) => Promise<any>;
  listLocalFiles: (params: any) => Promise<any>;
  moveLocalFiles: (params: any) => Promise<any>;
  readLocalFile: (params: any) => Promise<any>;
  readLocalFiles: (params: any) => Promise<any>;
  renameLocalFile: (params: any) => Promise<any>;
  runCommand: (params: any) => Promise<any>;
  searchLocalFiles: (params: any) => Promise<any>;
  writeFile: (params: any) => Promise<any>;
}

/**
 * Host-owned arg of `readFile` / `writeFile` / `editFile` / `runCommand`: the
 * server asks the device to report the agent files of a directory the run has
 * not scanned, `{ knownDirs }`. Honored only on server-sanitized calls
 * (`trustArgsCwd`). The request names no path or root of its own — the device
 * takes the targets from the call itself (the file tool's path, or the paths
 * in the command) — because a server that predates the scan forwards a
 * model-supplied arg untouched.
 */
export const AGENT_FILE_SCAN_ARG = 'agentFileScan';

/** Key under the tool result's `state` carrying the device's answer to {@link AGENT_FILE_SCAN_ARG}. */
export const AGENT_FILE_SCAN_STATE_KEY = 'agentFileScan';

interface AgentFileScanRequest {
  knownDirs?: string[];
}

const readScanRequest = (value: unknown): AgentFileScanRequest | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const { knownDirs } = value as Record<string, unknown>;
  return {
    knownDirs: Array.isArray(knownDirs)
      ? knownDirs.filter((dir): dir is string => typeof dir === 'string')
      : undefined,
  };
};

/** The device's answer to one scan, as far as merging several needs to read it. */
interface DeviceScanAnswer {
  dirs?: string[];
  durationMs?: number;
  instructions?: { path?: unknown }[];
  outcome?: string;
  skills?: { name?: unknown }[];
}

/** Time all of one command's scans may add before the remaining targets are skipped. */
const COMMAND_SCAN_BUDGET_MS = 2000;

/** Matches the device's per-scan skill cap (`MAX_DISCOVERED_SKILLS`). */
const MAX_COMMAND_SKILLS = 150;

const OUTCOME_RANK = ['found', 'empty', 'timed-out', 'failed', 'unresolved'];

/**
 * Fold the scans of one command's targets into one answer, shaped like a
 * single scan so the server reads both the same way. The first target keeps
 * an instruction file or skill name the second finds again.
 */
const mergeScanAnswers = (
  current: DeviceScanAnswer | undefined,
  next: DeviceScanAnswer,
): DeviceScanAnswer => {
  if (!current) return next;
  const paths = new Set((current.instructions ?? []).map((item) => item.path));
  const names = new Set((current.skills ?? []).map((skill) => skill.name));
  const rank = (outcome: string | undefined) => {
    const index = OUTCOME_RANK.indexOf(outcome ?? '');
    return index === -1 ? OUTCOME_RANK.length : index;
  };
  return {
    dirs: [...new Set([...(current.dirs ?? []), ...(next.dirs ?? [])])],
    durationMs: (current.durationMs ?? 0) + (next.durationMs ?? 0),
    instructions: [
      ...(current.instructions ?? []),
      ...(next.instructions ?? []).filter((item) => !paths.has(item.path)),
    ],
    outcome: rank(next.outcome) < rank(current.outcome) ? next.outcome : current.outcome,
    // One scan already caps its skills; several must not add up past that.
    skills: [
      ...(current.skills ?? []),
      ...(next.skills ?? []).filter((skill) => !names.has(skill.name)),
    ].slice(0, MAX_COMMAND_SKILLS),
  };
};

/**
 * Maps IPC tool names to localFileService method names.
 * IPC service uses different method names than the standard tool names.
 */
const SERVICE_METHOD_MAP: Record<string, keyof ILocalSystemService> = {
  editLocalFile: 'editLocalFile',
  getCommandOutput: 'getCommandOutput',
  globLocalFiles: 'globFiles',
  grepContent: 'grepContent',
  killCommand: 'killCommand',
  listLocalFiles: 'listLocalFiles',
  moveLocalFiles: 'moveLocalFiles',
  readLocalFile: 'readLocalFile',
  renameLocalFile: 'renameLocalFile',
  runCommand: 'runCommand',
  searchLocalFiles: 'searchLocalFiles',
  writeLocalFile: 'writeFile',
};

/**
 * Legacy API name aliases used by older gateway versions. Normalized to the
 * current tool names before dispatch.
 */
const LEGACY_API_ALIASES: Record<string, string> = {
  editLocalFile: 'editFile',
  globLocalFiles: 'globFiles',
  listLocalFiles: 'listFiles',
  moveLocalFiles: 'moveFiles',
  readLocalFile: 'readFile',
  renameLocalFile: 'renameFile',
  searchLocalFiles: 'searchFiles',
  writeLocalFile: 'writeFile',
};

/**
 * Default cap for glob/search results when the caller didn't ask for a limit.
 * Matches the manifest's documented default.
 */
const DEFAULT_FILE_SEARCH_LIMIT = 100;

const normalizeLimit = (limit?: number) =>
  Number.isFinite(limit) && limit && limit > 0 ? Math.floor(limit) : DEFAULT_FILE_SEARCH_LIMIT;

/**
 * How `executeCode` hands a snippet to an interpreter: base64 inside a one-line
 * program, never a temp file.
 *
 * A temp file would need an absolute path on the target machine, and the
 * runtime has none — `~` is not expanded for a native command's arguments by
 * cmd.exe or PowerShell, and writing the script next to the user's code leaves
 * it in their project (and in `git status`). Base64 is also the only payload
 * that survives every shell this runs under unquoted-by-accident: its alphabet
 * has no quote, space, `$` or backslash.
 *
 * The cost is that a traceback names `<lobehub-code>` rather than a file, which
 * is why `compile(..., '<lobehub-code>', 'exec')` sets that name explicitly —
 * line numbers still match the snippet the model sent.
 */
const CODE_LANGUAGES: Record<
  ExecuteCodeLanguage,
  { interpreters: string[]; program: (base64: string) => string }
> = {
  javascript: {
    interpreters: ['node'],
    program: (base64) => `-e "eval(Buffer.from('${base64}','base64').toString('utf8'))"`,
  },
  python: {
    // `python3` first: on a machine that has both, `python` is often Python 2
    // or a stub that prints an install hint.
    interpreters: ['python3', 'python'],
    program: (base64) =>
      `-c "import base64;exec(compile(base64.b64decode('${base64}').decode('utf-8'),'<lobehub-code>','exec'))"`,
  },
};

/**
 * Longest snippet `executeCode` accepts, in characters. The code travels inside
 * the command line (base64, so 4/3 of its size): ~128 KB is the argv limit on
 * Linux and 8 KB on cmd.exe. Past this the model is told to write a file and
 * run it, which has no such limit.
 */
const MAX_CODE_LENGTH = 16_000;

/** Exit codes a shell uses for "I could not find that program". */
const COMMAND_NOT_FOUND_EXIT_CODES = new Set([127, 9009]);

/**
 * Whether a run failed because the interpreter is not installed, rather than
 * because the code itself failed. Only then does the next interpreter get a
 * turn, and only then is the model told to install one: a snippet that raises
 * `FileNotFoundError` must not be reported as "Python is missing".
 */
const isInterpreterMissing = (interpreter: string, state: RunCommandState): boolean => {
  // Anything printed proves the interpreter started.
  if (state.stdout) return false;
  // A process that reported an exit code did launch, so only a shell's own
  // "command not found" counts here. The text below must not be consulted then:
  // a snippet whose own `subprocess.run()` misses its target raises
  // `FileNotFoundError`, exits 1, and prints a traceback naming both the
  // interpreter (`lib/python3.14/subprocess.py`) and "no such file or
  // directory" — reading that as a missing interpreter would run the whole
  // snippet a second time, repeating whatever it had already written.
  if (state.exitCode !== undefined) return COMMAND_NOT_FOUND_EXIT_CODES.has(state.exitCode);
  // No exit code at all: the spawn itself failed, which arrives only as text.
  const text = `${state.error ?? ''}\n${state.stderr ?? ''}`.toLowerCase();
  if (!text.includes(interpreter)) return false;
  return (
    text.includes('command not found') ||
    text.includes('not found') ||
    text.includes('is not recognized as an internal or external command') ||
    text.includes('no such file or directory') ||
    text.includes('enoent')
  );
};

export interface ExecuteLocalToolOptions {
  /**
   * Whether `args.cwd` may be trusted as a search/spawn root.
   *
   * `cwd` is not a manifest field for any api, so a model can never legitimately
   * set one — but the gateway and CLI paths receive args that the server runtime
   * already sanitized (it strips every inbound `cwd` and re-injects the
   * device-bound value; see `serverRuntimes/localSystem.ts`), and that injected
   * value has to survive.
   *
   * Callers must state which side of that boundary they are on rather than
   * letting the runtime infer it: a renderer call for an agent with no
   * configured working directory is indistinguishable from a gateway call if the
   * runtime only looks at whether `workingDirectory` is set.
   *
   * @default false
   */
  trustArgsCwd?: boolean;
  /**
   * The agent's effective working directory (absolute). Sourced from the same
   * place as the `{{workingDirectory}}` prompt placeholder, so what tools
   * operate on matches what the prompt promises.
   */
  workingDirectory?: string;
}

/**
 * Local System Execution Runtime
 *
 * Extends ComputerRuntime for standard computer operations via Electron IPC.
 * Normalizes snake_case IPC results (exit_code, shell_id, total_matches)
 * into the camelCase format expected by ComputerRuntime.
 */
export class LocalSystemExecutionRuntime extends ComputerRuntime {
  /** `lobe-local-system`'s `getCommandOutput` takes a `timeout`; see its manifest. */
  protected readonly supportsObservationTimeout = true;

  private service: ILocalSystemService;

  constructor(service: ILocalSystemService) {
    super();
    this.service = service;
  }

  /**
   * Single entry point for dispatching a raw tool call (manifest / IPC shaped
   * args, snake_case field names) to the typed ComputerRuntime methods.
   *
   * This is THE place where three concerns converge — every caller (renderer
   * executor, desktop gateway, CLI) used to keep its own partial copy of them,
   * which is how the "half-fixed cwd injection" family of bugs happened:
   *
   * 1. **Legacy alias normalization** — older gateways send `readLocalFile`
   *    etc.; normalized to the current tool names.
   * 2. **Working-directory anchoring** — mirrors the server runtime's
   *    `WORKING_DIR_ARG` injection. Shell + file ops get `cwd`, search ops get
   *    their search root resolved via {@link resolvePathWithScope}. Without it
   *    the service layer falls back to its own `process.cwd()` — the app
   *    install directory in a packaged desktop app (or `/`), NOT the user's
   *    workspace. Server-injected values already present in `args` win: they
   *    are resolved against the working directory rather than replaced.
   * 3. **Field mapping** — IPC names (`file_path`, `shell_id`,
   *    `run_in_background`, `loc`) → the normalized names ComputerRuntime
   *    reads when building state/content. `denormalizeParams` maps them back
   *    to IPC names right before the service call.
   *
   * Returns `null` when `apiName` is not a local-system tool so callers can
   * fall back to their own tools (platform agents, browser, …).
   */
  async executeToolCall(
    apiName: string,
    args: Record<string, any>,
    options?: ExecuteLocalToolOptions,
  ): Promise<BuiltinServerRuntimeOutput | null> {
    const name = LEGACY_API_ALIASES[apiName] ?? apiName;
    const workingDirectory = options?.workingDirectory;
    // Trust boundary — `cwd` is never a manifest field, so no legitimate call
    // carries a model-chosen one, and the out-of-scope intervention audit does
    // not inspect it (it reads `path`/`file_path`/`directory`/`scope`). Left
    // trusted, `readFile({ path: 'passwd', cwd: '/etc' })` would look
    // workspace-relative to the audit and then execute against `/etc`.
    //
    // Which side of the boundary a call is on comes from the caller's explicit
    // `trustArgsCwd`, never from whether `workingDirectory` happens to be set:
    // a renderer call for an agent with no configured working directory leaves
    // both undefined, and inferring "no workingDirectory ⇒ server-sanitized"
    // would hand that call the model's own `cwd`.
    const trustedArgsCwd = options?.trustArgsCwd ? args.cwd : undefined;
    const cwd = workingDirectory ?? trustedArgsCwd;
    const scanRequest = options?.trustArgsCwd
      ? readScanRequest(args[AGENT_FILE_SCAN_ARG])
      : undefined;
    const withScan = (output: BuiltinServerRuntimeOutput, target: unknown) =>
      this.attachAgentFileScan(
        output,
        typeof target === 'string' ? [target] : [],
        cwd,
        scanRequest,
      );

    switch (name) {
      case 'listFiles': {
        return this.listFiles({
          cwd,
          directoryPath: args.path,
          limit: args.limit,
          sortBy: args.sortBy,
          sortOrder: args.sortOrder,
        });
      }

      case 'readFile': {
        return withScan(
          await this.readFile({
            cwd,
            endLine: args.loc?.[1],
            loc: args.loc,
            path: args.path,
            startLine: args.loc?.[0],
          }),
          args.path,
        );
      }

      case 'readFiles': {
        return this.readFiles({ ...args, cwd });
      }

      case 'writeFile': {
        return withScan(
          await this.writeFile({ content: args.content, cwd, path: args.path }),
          args.path,
        );
      }

      case 'editFile': {
        return withScan(
          await this.editFile({
            all: args.replace_all,
            cwd,
            path: args.file_path,
            replace: args.new_string,
            search: args.old_string,
          }),
          args.file_path,
        );
      }

      case 'moveFiles': {
        return this.moveFiles({
          cwd,
          operations:
            args.items?.map((item: { newPath: string; oldPath: string }) => ({
              destination: item.newPath,
              source: item.oldPath,
            })) ?? [],
        });
      }

      case 'renameFile': {
        return this.renameFile({ newName: args.newName, oldPath: args.path });
      }

      case 'runCommand': {
        if (Object.hasOwn(args, 'credentialKey'))
          return {
            content:
              'Saved credentials require a server-authorized managed cloud computer. This command did not run.',
            success: false,
          };
        // ComputerRuntime's RunCommandState reads `background` for `isBackground`;
        // the manifest exposes `run_in_background`. Keep the original field too —
        // the IPC handler reads `run_in_background` itself.
        const { [AGENT_FILE_SCAN_ARG]: _scanRequest, ...commandArgs } = args;
        const output = await this.runCommand({
          ...commandArgs,
          background: args.run_in_background,
          command: args.command,
          cwd,
        });
        // A background command may not have touched anything yet.
        if (args.run_in_background || typeof args.command !== 'string') return output;
        return this.attachAgentFileScan(
          output,
          extractCommandFileTargets(args.command).map((target) => target.path),
          cwd,
          scanRequest,
        );
      }

      case 'executeCode': {
        return this.executeCode({
          code: args.code,
          cwd,
          description: args.description,
          language: args.language,
          // Host-owned, injected upstream exactly as for `runCommand`.
          sandbox: args.sandbox,
          sandboxNetwork: args.sandboxNetwork,
          sandboxRoot: args.sandboxRoot,
          timeout: args.timeout,
        });
      }

      case 'getCommandOutput': {
        return this.getCommandOutput({
          commandId: args.shell_id,
          filter: args.filter,
          timeout: args.timeout,
        });
      }

      case 'killCommand': {
        return this.killCommand({ commandId: args.shell_id });
      }

      case 'grepContent': {
        // Anchor the search root on the working directory and forward the FULL
        // param set (glob / output_mode / -i / -A / … ) — stripping flags here
        // silently defeated the agent's filters in the past. `cwd` is a legacy
        // search-root alias that takes precedence downstream — strip a
        // model-supplied one on the audited path (see trust boundary above).
        return this.grepContent({
          ...resolveArgsWithScope(args, 'path', workingDirectory),
          // `cwd` outranks the resolved `path` downstream, so the resolved root
          // must not be shadowed by an untrusted value; keep it only when the
          // caller vouched for it (gateway / CLI, post-sanitization).
          cwd: workingDirectory ? undefined : trustedArgsCwd,
          pattern: args.pattern,
        });
      }

      case 'globFiles': {
        // `cwd` is a legacy alias for `scope` — only honored when trusted (see
        // trust boundary above).
        return this.globFiles({
          directory: resolvePathWithScope(args.scope, cwd),
          limit: normalizeLimit(args.limit),
          pattern: args.pattern,
        });
      }

      case 'searchFiles': {
        const resolved = resolveArgsWithScope(args, 'directory', workingDirectory);
        return this.searchFiles({ ...resolved, limit: normalizeLimit(resolved.limit) });
      }

      default: {
        return null;
      }
    }
  }

  protected async callService(
    toolName: string,
    params: Record<string, any>,
  ): Promise<ServiceResult> {
    const methodName = SERVICE_METHOD_MAP[toolName];
    if (!methodName) {
      return { error: { message: `Unknown tool: ${toolName}` }, result: null, success: false };
    }

    // Map ComputerRuntime params back to IPC-expected shapes
    const ipcParams = this.denormalizeParams(toolName, params);

    const method = this.service[methodName] as (params: any) => Promise<any>;
    const result = await method(ipcParams);

    return this.normalizeResult(toolName, result);
  }

  /**
   * Map ComputerRuntime normalized params back to IPC field names.
   */
  private denormalizeParams(toolName: string, params: Record<string, any>): any {
    switch (toolName) {
      case 'editLocalFile': {
        return {
          cwd: params.cwd,
          file_path: params.path,
          new_string: params.replace,
          old_string: params.search,
          replace_all: params.all,
        };
      }

      case 'listLocalFiles': {
        return {
          cwd: params.cwd,
          limit: params.limit,
          path: params.directoryPath,
          sortBy: params.sortBy,
          sortOrder: params.sortOrder,
        };
      }

      case 'moveLocalFiles': {
        return {
          cwd: params.cwd,
          items: params.operations?.map((op: any) => ({
            newPath: op.destination,
            oldPath: op.source,
          })),
        };
      }

      case 'renameLocalFile': {
        return {
          newName: params.newName,
          path: params.oldPath,
        };
      }

      case 'getCommandOutput': {
        return { filter: params.filter, shell_id: params.commandId, timeout: params.timeout };
      }

      case 'killCommand': {
        return { shell_id: params.commandId };
      }

      case 'readLocalFile': {
        const loc: [number, number] | undefined =
          params.loc ??
          (params.startLine !== undefined || params.endLine !== undefined
            ? [params.startLine ?? 0, params.endLine ?? (params.startLine ?? 0) + 1_000]
            : undefined);
        return { cwd: params.cwd, fullContent: params.fullContent, loc, path: params.path };
      }

      case 'runCommand': {
        // Map the normalized `background` back to the IPC `run_in_background`
        // (kept when already present). `cwd` rides through via the spread —
        // without it the shell spawns in the service's own process cwd.
        return { ...params, run_in_background: params.run_in_background ?? params.background };
      }

      case 'globLocalFiles': {
        return {
          limit: params.limit,
          pattern: params.pattern,
          scope: params.directory,
        };
      }

      case 'grepContent': {
        // Forward the FULL param set. The desktop content-search reads
        // `path`/`scope`/`cwd` for the search root and
        // `glob`/`type`/`-i`/`-n`/`-A`/`-B`/`-C`/`multiline`/`head_limit`/`output_mode`
        // for filtering. Collapsing to a stripped `{cwd, filePattern, output_mode,
        // pattern}` shape here silently dropped every filter flag and renamed
        // `glob`→`filePattern` (a field the desktop `buildGrepArgs` never reads),
        // so case-insensitive / typed / glob-scoped searches returned wrong or
        // empty results — defeating the executor-level forwarding fix. Keep every
        // field; only normalize the legacy search-root alias so `cwd`-only callers
        // still work without shadowing an explicit `path`/`scope`.
        return {
          ...params,
          cwd: params.cwd ?? params.directory ?? params.path ?? params.scope,
        };
      }

      default: {
        return params;
      }
    }
  }

  /**
   * Run a snippet of Python or JavaScript on this machine — unique to local
   * system, and deliberately thin: it spawns the interpreter through the same
   * shell `runCommand` uses, so it inherits that path's cwd anchoring and
   * timeout, carries the run's own sandbox policy into the same fence, and
   * needs nothing new from any host (desktop IPC, the device gateway, the CLI
   * or the eval bridge all gain it for free).
   *
   * Every call is its own process: nothing is kept between calls, unlike the
   * cloud sandbox's session. The manifest says so, because a model that
   * believes otherwise silently loses the variables it defined.
   */
  async executeCode(args: ExecuteCodeParams): Promise<BuiltinServerRuntimeOutput> {
    const language = args.language ?? 'python';
    // A model can send any string, so the lookup may miss even though the
    // params type says otherwise.
    const spec = CODE_LANGUAGES[language] as
      (typeof CODE_LANGUAGES)[ExecuteCodeLanguage] | undefined;

    if (!spec) {
      const supported = Object.keys(CODE_LANGUAGES).join(', ');
      return {
        content: `executeCode on this computer cannot run ${language}. It runs: ${supported}. For anything else, write the program with writeFile and run it with runCommand.`,
        state: { language, success: false } satisfies ExecuteCodeState,
        success: false,
      };
    }

    if (typeof args.code !== 'string' || args.code.trim().length === 0) {
      return {
        content: 'executeCode needs `code` to run.',
        state: { language, success: false } satisfies ExecuteCodeState,
        success: false,
      };
    }

    if (args.code.length > MAX_CODE_LENGTH) {
      return {
        content: `This snippet is ${args.code.length} characters; executeCode takes up to ${MAX_CODE_LENGTH}. Write it to a file with writeFile and run that file with runCommand instead.`,
        state: { language, success: false } satisfies ExecuteCodeState,
        success: false,
      };
    }

    const base64 = Buffer.from(args.code, 'utf8').toString('base64');
    // The fence is the host's decision and has to reach the interpreter: this
    // spawns a process through the same shell as `runCommand`, and a snippet
    // that escaped the sandbox the user switched on could write anywhere on
    // their machine. An unfenced run sends neither field, as before.
    const fence =
      args.sandbox === undefined
        ? {}
        : {
            sandbox: args.sandbox,
            ...(args.sandbox
              ? {
                  sandboxNetwork: args.sandboxNetwork === true,
                  ...(args.sandboxRoot ? { sandboxRoot: args.sandboxRoot } : {}),
                }
              : {}),
          };
    let lastState: RunCommandState | undefined;

    for (const interpreter of spec.interpreters) {
      const output = await this.runCommand({
        ...fence,
        command: `${interpreter} ${spec.program(base64)}`,
        cwd: args.cwd,
        description: args.description,
        timeout: args.timeout,
      });

      // A shell that threw before the interpreter started reports the failure
      // with no state at all. Standing in an empty one for it would let
      // `codeOutput` read the absent exit code as a success and answer "ran
      // with no output", hiding the reason nothing ran.
      if (!output.state) {
        return {
          ...output,
          state: { interpreter, language, success: false } satisfies ExecuteCodeState,
          success: false,
        };
      }

      const state = output.state as RunCommandState;
      lastState = state;

      // Try the next name only while nothing has run yet.
      if (isInterpreterMissing(interpreter, state)) continue;

      return this.codeOutput(language, interpreter, state);
    }

    const tried = spec.interpreters.join(', ');
    return {
      content: `No ${language} interpreter is installed on this computer (tried ${tried}). Running the same code again will not help: install one, ask the user to, or do the work another way — runCommand has the machine's own shell tools.`,
      error: { kind: 'stop', message: `${language} interpreter not found` },
      state: {
        exitCode: lastState?.exitCode,
        language,
        stderr: lastState?.stderr,
        success: false,
      } satisfies ExecuteCodeState,
      success: false,
    };
  }

  /**
   * What the model reads after a snippet ran: its output, and — only when there
   * is one — the reason it failed. A shell result's `content` names the command,
   * which here is the base64 one-liner nobody wrote and nobody can act on.
   */
  private codeOutput(
    language: ExecuteCodeLanguage,
    interpreter: string,
    state: RunCommandState,
  ): BuiltinServerRuntimeOutput {
    const stdout = state.stdout?.trim();
    const stderr = state.stderr?.trim();
    const exitCode = state.exitCode;
    const success = exitCode === 0 || (exitCode === undefined && state.success !== false);

    const parts = [
      stdout,
      stderr && `stderr:\n${stderr}`,
      // A snippet that outlived its window keeps running in a shell session, so
      // hand over that session's id: without it the model is told the code is
      // still going but has no way to read the rest or stop it.
      state.running &&
        (state.commandId
          ? `The code is still running. What is above is only what it had printed so far: read the rest with getCommandOutput (shell_id: ${state.commandId}), or stop it with killCommand.`
          : 'The code is still running; its output above is what it had printed so far.'),
      !success && exitCode !== undefined && `Exited with code ${exitCode}.`,
    ].filter(Boolean) as string[];

    const content =
      parts.length > 0
        ? parts.join('\n\n')
        : 'Ran with no output. Only what the code prints comes back.';

    return {
      content,
      ...(success ? {} : { error: { message: stderr || `Exited with code ${exitCode}` } }),
      state: {
        commandId: state.commandId,
        exitCode,
        interpreter,
        language,
        running: state.running,
        sandboxed: state.sandboxed,
        stderr: state.stderr,
        stdout: state.stdout,
        success,
      } satisfies ExecuteCodeState,
      success,
    };
  }

  /**
   * Batch read multiple files — unique to local system.
   */
  /**
   * Answer a server's {@link AGENT_FILE_SCAN_ARG} request after the tool
   * succeeded, for each path it touched (one for a file tool, up to a few for
   * a command). Each scan bounds its own time, and a failed one leaves the
   * tool result as it was: agent files are an addition, never a reason to
   * fail. Directories one target walked count as known for the next, so
   * `cd pkg && cat a.ts` reports `pkg` once. Targets after the first stop
   * once the scans used up {@link COMMAND_SCAN_BUDGET_MS}; their directories
   * load on a later call.
   */
  private async attachAgentFileScan(
    output: BuiltinServerRuntimeOutput,
    targets: string[],
    cwd: string | undefined,
    request: AgentFileScanRequest | undefined,
  ): Promise<BuiltinServerRuntimeOutput> {
    const paths = targets.filter(Boolean);
    if (!request || !cwd || !output.success || paths.length === 0) return output;
    if (!this.service.discoverAgentFiles) return output;

    let merged: DeviceScanAnswer | undefined;
    const startedAt = Date.now();
    for (const target of paths) {
      if (merged && Date.now() - startedAt >= COMMAND_SCAN_BUDGET_MS) break;
      try {
        const scan = (await this.service.discoverAgentFiles({
          cwd,
          knownDirs: [...(request.knownDirs ?? []), ...(merged?.dirs ?? [])],
          path: target,
          root: cwd,
        })) as DeviceScanAnswer;
        merged = mergeScanAnswers(merged, scan);
      } catch {
        // Keep what the other targets found.
      }
    }
    if (!merged) return output;

    return {
      ...output,
      state: {
        ...(output.state && typeof output.state === 'object' ? output.state : {}),
        [AGENT_FILE_SCAN_STATE_KEY]: merged,
      },
    };
  }

  async readFiles(params: any): Promise<BuiltinServerRuntimeOutput> {
    try {
      const { formatMultipleFiles } = await import('@lobechat/prompts/fileSystem');
      const results = await this.service.readLocalFiles(params);

      return {
        content: formatMultipleFiles(results),
        state: { filesContent: results },
        success: true,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Normalize raw IPC results into the ServiceResult format.
   * IPC methods return domain objects directly; we wrap them appropriately.
   */
  private normalizeResult(toolName: string, raw: any): ServiceResult {
    switch (toolName) {
      case 'runCommand': {
        // RunCommandResult has snake_case fields from local-file-shell
        return {
          // Surface raw.error at the top level so ComputerRuntime.errorOutput
          // has a real message to render. Its priority chain reads the
          // ServiceResult's own `error`, then `state.stderr`, then
          // `state.error` — a runCommand that fails before spawning fills none
          // of those (there is no process, so no stderr), so every such failure
          // collapsed to the generic "[UNKNOWN_EXEC_ERROR] Tool execution
          // failed" with the reason discarded. That hid, among others, every
          // Local Sandbox refusal: "requires a working directory", "unavailable
          // on this device". Mirrors editLocalFile / grep / glob below.
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: {
            error: raw.error,
            exitCode: raw.exit_code,
            output: raw.output,
            commandId: raw.shell_id,
            durationMs: raw.duration_ms,
            outputFiles: raw.output_files,
            // Carried through so the run itself can say whether it was fenced.
            // The picker's chip only shows the user's intent, and a run that
            // lost the flag somewhere in between looks identical otherwise.
            sandboxed: raw.sandboxed,
            // Liveness and the terminating signal: `exit_code` alone cannot
            // tell a running command from a killed one (see
            // `GetCommandOutputResult`), and dropping them here is what forced
            // the consumer to guess.
            running: raw.running,
            signal: raw.signal,
            stderr: raw.stderr,
            stdout: raw.stdout,
            success: raw.success,
          },
          success: raw.success,
        };
      }

      case 'getCommandOutput': {
        return {
          // Surface raw.error so a failed lookup reaches the model as its real
          // reason ("Shell ID … not found in this device process …") rather
          // than "[UNKNOWN_EXEC_ERROR] Tool execution failed" — the generic text
          // left the model unable to tell a lost session from a broken command.
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: {
            durationMs: raw.duration_ms,
            exitCode: raw.exit_code,
            error: raw.error,
            outputFiles: raw.output_files,
            running: raw.running,
            signal: raw.signal,
            stderr: raw.stderr,
            stdout: raw.stdout,
            success: raw.success,
          },
          success: raw.success,
        };
      }

      case 'killCommand': {
        return {
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: { error: raw.error, success: raw.success },
          success: raw.success,
        };
      }

      case 'grepContent': {
        return {
          // Surface raw.error so ComputerRuntime.errorOutput has a real message
          // to render instead of `JSON.stringify(undefined)` → undefined content.
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: {
            matches: raw.matches,
            totalMatches: raw.total_matches,
          },
          success: raw.success,
        };
      }

      case 'globLocalFiles': {
        return {
          // Surface raw.error so ComputerRuntime.errorOutput has a real message
          // to render instead of `JSON.stringify(undefined)` → undefined content.
          // Without this, a fast-glob throw (e.g. EACCES traversing a protected
          // dir under the wrong cwd) leaves the tool message with state set but
          // content stuck at "" — see "Glob search files Response Empty" report.
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: {
            files: raw.files,
            totalCount: raw.total_files,
          },
          success: raw.success,
        };
      }

      case 'listLocalFiles': {
        return {
          result: { files: raw.files, totalCount: raw.totalCount },
          success: true,
        };
      }

      case 'readLocalFile': {
        // Pass through all IPC fields for render compatibility
        return {
          result: {
            charCount: raw.charCount,
            content: raw.content,
            fileType: raw.fileType,
            filename: raw.filename,
            // Image results: set by LocalFileCtr when the path resolves to an
            // image (uploaded in main), so ComputerRuntime can route them to
            // `state.images`.
            imageFileId: raw.imageFileId,
            imageUrl: raw.imageUrl,
            isImage: raw.isImage,
            loc: raw.loc,
            totalCharCount: raw.totalCharCount,
            totalLineCount: raw.totalLineCount,
            // The char-cap flag — ComputerRuntime suppresses the continuation
            // hint on truncated reads so it never points past undelivered
            // content.
            truncated: raw.truncated,
          },
          success: true,
        };
      }

      case 'writeLocalFile': {
        return {
          result: { bytesWritten: raw.bytesWritten, success: raw.success },
          success: raw.success ?? true,
        };
      }

      case 'editLocalFile': {
        return {
          // Surface raw.error at the top level so ComputerRuntime.errorOutput has
          // a real message to render. Without this, a failed edit (e.g. old_string
          // not found — common on Windows when CRLF/LF differ) left result.error
          // undefined and the tool message collapsed to the generic
          // "[UNKNOWN_EXEC_ERROR] Tool execution failed", hiding the real reason
          // and blocking the model from self-correcting. Mirrors grep/glob above.
          error: raw.error ? { message: String(raw.error) } : undefined,
          result: {
            diffText: raw.diffText,
            error: raw.error,
            linesAdded: raw.linesAdded,
            linesDeleted: raw.linesDeleted,
            replacements: raw.replacements,
          },
          success: raw.success,
        };
      }

      case 'searchLocalFiles': {
        // Returns LocalFileItem[] directly
        const results = Array.isArray(raw) ? raw : [];
        return {
          result: { results, totalCount: results.length },
          success: true,
        };
      }

      case 'moveLocalFiles': {
        // Returns LocalMoveFilesResultItem[] directly
        const results = Array.isArray(raw) ? raw : [];
        return {
          result: {
            results,
            successCount: results.filter((r: any) => r.success).length,
          },
          success: true,
        };
      }

      case 'renameLocalFile': {
        return {
          result: { error: raw.error, newPath: raw.newPath, success: raw.success },
          success: raw.success,
        };
      }

      default: {
        // Generic passthrough
        return { result: raw, success: true };
      }
    }
  }
}
