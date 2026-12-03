import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';

import { detectDshCommand } from '../adapters/deepseekHarness/session';
import type {
  ExternalAgentDescriptor,
  ExternalAgentInvocation,
  ExternalAgentListing,
  ExternalAgentPresetType,
} from '../config';
import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  getExternalAgentPreset,
  HETEROGENEOUS_AGENT_CONFIGS,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from '../config';
import {
  listExternalAgentRegistrations,
  readExternalAgentRegistration,
  resolveExternalAgentRegistryDir,
} from '../external/registry';
import { invocationFromRegistration } from '../externalAgentInvocation';
import { resolveCliSpawnPlan } from '../spawn/cliSpawn';
import type { CliCommandStatus } from '../spawn/resolveCliCommand';
import {
  detectHeterogeneousCliCommand,
  detectValidatedCommandCandidates,
  invalidateLoginShellPathCache,
  locateUserCommand,
  resolveUserSpawnPath,
} from '../spawn/resolveCliCommand';
import type { HeterogeneousAgentScanMap, HeterogeneousAgentScanStatus } from './types';

// Hosts that run external agents (the desktop main process) import from this Node-only subpath
// alone, so the pure turn helpers they need are re-exported here.
export { CUSTOM_EXTERNAL_AGENT_TYPE, isExternalAgentType } from '../config';
export {
  buildExternalAgentCommandLine,
  captureExternalAgentSessionId,
  readExternalAgentReply,
} from '../externalAgentInvocation';

/**
 * Host-side scanner behind the `scanHeterogeneousAgents` device tool: probes
 * every known heterogeneous agent type on the current machine in one pass.
 * Runs in Node contexts only (the `lh connect` CLI and Electron main) — like
 * `resolveCliCommand`, it must be imported via its dedicated subpath
 * (`@lobechat/heterogeneous-agents/scanHost`), never from a browser bundle.
 */

const getExternalAgentCommandCandidates = (config: ExternalAgentDescriptor): string[] => {
  if (platform() !== 'darwin' && platform() !== 'linux') return [config.cli.command];

  return [
    config.cli.command,
    ...(config.cli.wellKnownHomePaths ?? []).map((relativePath) =>
      path.join(homedir(), ...relativePath.split('/')),
    ),
  ];
};

const buildExternalAgentEnvironment = (
  status: CliCommandStatus,
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => ({
  ...baseEnv,
  ...(status.resolvedPathEnv && { PATH: status.resolvedPathEnv }),
});

const isUnresolvedWindowsShim = (command: string): boolean =>
  platform() === 'win32' && /\.(?:bat|cmd)$/i.test(command);

/**
 * Resolve and validate a built-in external agent's executable using the same
 * login-shell PATH and Windows npm-shim handling as the CLI agent resolver.
 * This is the detection/capability boundary; execution sites must use
 * `resolveExternalAgentRuntime` so the validated path and environment cannot
 * be separated.
 */
export const resolveExternalAgentCommand = async (type: string): Promise<CliCommandStatus> => {
  const config = getExternalAgentPreset(type);
  if (!config) return { available: false, error: `Unknown external agent: ${type}` };

  const {
    helpKeywords,
    keywords,
    pattern: validationPattern,
  }: ExternalAgentDescriptor['cli']['validation'] = config.cli.validation;
  const validation = {
    ...(helpKeywords && { validateHelpKeywords: [...helpKeywords] }),
    ...(keywords && { validateKeywords: [...keywords] }),
    ...(validationPattern && { validatePattern: new RegExp(validationPattern) }),
  };

  const status = await detectValidatedCommandCandidates(
    getExternalAgentCommandCandidates(config),
    validation,
  );
  if (status.available && status.path) {
    try {
      const spawnPlan = await resolveCliSpawnPlan(
        status.path,
        [],
        buildExternalAgentEnvironment(status, process.env),
      );
      if (!isUnresolvedWindowsShim(spawnPlan.command)) return status;
    } catch {
      // A command that validates but cannot produce a shell-free spawn plan is
      // not executable by a task. Report it unavailable so scan and execution
      // cannot disagree.
    }
  }

  return {
    available: false,
    error: `${type} was not found or failed validation`,
  };
};

/** @deprecated Use `resolveExternalAgentCommand`. */
export const resolveRemotePlatformCommand = resolveExternalAgentCommand;

export interface ExternalAgentCommandOutput {
  stderr: string;
  stdout: string;
}

export interface ExternalAgentSpawnPlan {
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
}

export type ExternalAgentCommandRuntime =
  | {
      available: false;
      error: string;
    }
  | {
      available: true;
      execute: (
        args: string[],
        options?: { timeout?: number },
      ) => Promise<ExternalAgentCommandOutput>;
      prepareSpawn: (args: string[]) => Promise<ExternalAgentSpawnPlan>;
      version?: string;
    };

/** @deprecated Use `ExternalAgentCommandOutput`. */
export type RemotePlatformCommandOutput = ExternalAgentCommandOutput;
/** @deprecated Use `ExternalAgentSpawnPlan`. */
export type RemotePlatformSpawnPlan = ExternalAgentSpawnPlan;
/** @deprecated Use `ExternalAgentCommandRuntime`. */
export type RemotePlatformCommandRuntime = ExternalAgentCommandRuntime;

const executeSpawnPlan = (
  spawnPlan: ExternalAgentSpawnPlan,
  timeout = 5000,
): Promise<ExternalAgentCommandOutput> =>
  new Promise((resolve, reject) => {
    execFile(
      spawnPlan.command,
      spawnPlan.args,
      {
        encoding: 'utf8',
        env: spawnPlan.env,
        timeout,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }

        resolve({ stderr: stderr.toString(), stdout: stdout.toString() });
      },
    );
  });

const runtimeFor = (
  executablePath: string,
  env: NodeJS.ProcessEnv,
  version?: string,
): ExternalAgentCommandRuntime => {
  const prepareSpawn = async (args: string[]): Promise<ExternalAgentSpawnPlan> => {
    const plan = await resolveCliSpawnPlan(executablePath, args, env);
    return { ...plan, env: plan.env ?? env };
  };

  return {
    available: true,
    execute: async (args, options) => executeSpawnPlan(await prepareSpawn(args), options?.timeout),
    prepareSpawn,
    version,
  };
};

/**
 * Resolve one validated built-in external agent executable and bind every
 * execution to the exact PATH that validated it. Consumers keep their own task
 * lifecycle, but cannot accidentally fall back to a bare command or skip Windows
 * shim expansion when preparing a child process.
 */
export const resolveExternalAgentPresetRuntime = async (
  type: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<ExternalAgentCommandRuntime> => {
  const status = await resolveExternalAgentCommand(type);
  if (!status.available || !status.path) {
    return {
      available: false,
      error: status.error ?? `${type} was not found or failed validation`,
    };
  }

  return runtimeFor(status.path, buildExternalAgentEnvironment(status, baseEnv), status.version);
};

/** @deprecated Use `resolveExternalAgentPresetRuntime`. */
export const resolveRemotePlatformRuntime = resolveExternalAgentPresetRuntime;

/**
 * Whether a located command is a file this process may execute. `locateUserCommand` hands a
 * path-like command (`/opt/agent/bin/run`) back without touching the filesystem, so a registered
 * path that was moved or lost its exec bit would otherwise report as available and only fail at
 * spawn. Windows has no exec bit; there the file existing is the check.
 */
const isExecutableFile = async (filePath: string): Promise<boolean> => {
  try {
    if (!(await stat(filePath)).isFile()) return false;
    await access(filePath, platform() === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * A registered agent's command is the person's own, so there is no version banner to validate:
 * finding an executable file for it, on the login-shell PATH or at the absolute path it names, is
 * the check. A relative command (`./bin/agent`) resolves against the task's working directory,
 * which neither a scan nor this resolver knows, so it is left to the spawn — whose failure
 * `waitForExternalAgentPid` turns into a failed task.
 */
const resolveRegisteredCommandRuntime = async (
  command: string,
  baseEnv: NodeJS.ProcessEnv,
): Promise<ExternalAgentCommandRuntime> => {
  const userPath = await resolveUserSpawnPath(baseEnv.PATH);
  const env = { ...baseEnv, ...(userPath && { PATH: userPath }) };
  const located = await locateUserCommand(command, env);
  if (!located) return { available: false, error: `\`${command}\` was not found on PATH` };
  if (path.isAbsolute(located.path) && !(await isExecutableFile(located.path))) {
    return { available: false, error: `\`${located.path}\` is not an executable file` };
  }
  return runtimeFor(located.path, env);
};

export interface ExternalAgentTarget {
  /** `externalAgentId` of the agent row: a registry id, or an OpenClaw agent name. */
  externalAgentId?: string;
  /** Override for tests and for hosts that keep the registry elsewhere. */
  registryDir?: string;
  type: string;
}

export type ResolvedExternalAgent =
  | { available: false; error: string }
  | {
      available: true;
      /** The id to put in `{agentId}`; a registered agent runs as itself, so none. */
      agentId?: string;
      invocation: ExternalAgentInvocation;
      runtime: Extract<ExternalAgentCommandRuntime, { available: true }>;
    };

/**
 * Everything a device needs to run one external agent: how to invoke it, and the executable to
 * invoke. A built-in preset comes from the catalog; a registered agent from this machine's
 * registry — and only from there, whatever the dispatch asked for.
 */
export const resolveExternalAgent = async (
  { externalAgentId, registryDir, type }: ExternalAgentTarget,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedExternalAgent> => {
  if (type === CUSTOM_EXTERNAL_AGENT_TYPE) {
    const id = externalAgentId?.trim();
    if (!id) return { available: false, error: 'No external agent id was given' };
    const registration = readExternalAgentRegistration(id, registryDir);
    if (!registration) {
      return {
        available: false,
        error: `External agent "${id}" is not registered on this device`,
      };
    }
    const runtime = await resolveRegisteredCommandRuntime(registration.command, baseEnv);
    if (runtime.available === false) return runtime;
    return { available: true, invocation: invocationFromRegistration(registration), runtime };
  }

  const preset = getExternalAgentPreset(type);
  if (!preset) return { available: false, error: `Unknown external agent: ${type}` };
  const runtime = await resolveExternalAgentPresetRuntime(type, baseEnv);
  if (runtime.available === false) return runtime;
  return {
    agentId: externalAgentId,
    available: true,
    invocation: preset.invocation,
    runtime,
  };
};

export const probeExternalAgent = async (
  type: ExternalAgentPresetType,
): Promise<HeterogeneousAgentScanStatus> => {
  const status = await resolveExternalAgentCommand(type);
  return status.available
    ? { available: true, version: status.version }
    : { available: false, reason: status.error };
};

/** @deprecated Use `probeExternalAgent`. */
export const probeRemotePlatform = probeExternalAgent;

/**
 * The external agents registered on this machine, with whether each one's command can be found
 * now. Identity only — the command never leaves the device.
 */
export const scanRegisteredExternalAgents = async (
  registryDir = resolveExternalAgentRegistryDir(),
): Promise<ExternalAgentListing[]> =>
  Promise.all(
    listExternalAgentRegistrations(registryDir).map(async ({ id, registration }) => {
      const runtime = await resolveRegisteredCommandRuntime(registration.command, process.env);
      return {
        available: runtime.available,
        ...(registration.avatar && { avatar: registration.avatar }),
        ...(registration.description && { description: registration.description }),
        id,
        ...(runtime.available === false && { reason: runtime.error }),
        title: registration.title,
      };
    }),
  );

/**
 * The detector leaves `error` unset for a missing `dsh`, so the row needs its own
 * reason. An unexpected probe error stays on this row instead of rejecting the scan.
 */
const probeLocalRuntime = async (
  config: (typeof LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS)[number],
): Promise<HeterogeneousAgentScanStatus> => {
  try {
    const status = await detectDshCommand(config.defaultCommand);
    return status.available
      ? { available: true, version: status.version }
      : {
          available: false,
          reason:
            status.error ??
            `${config.title} (${config.defaultCommand}) was not found or failed validation`,
          version: status.version,
        };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * Probe every known agent type on this machine.
 *
 * Each scan re-reads the login-shell PATH first. The scanner lives in a
 * long-running host (`lh connect`, Electron main) that otherwise keeps the PATH
 * it read at startup for the whole process, so a CLI installed afterwards —
 * the reason someone presses "Rescan device" — stayed invisible until the host
 * was restarted. All probes of one scan still share a single shell read.
 */
export const scanHeterogeneousAgentsOnHost = async (): Promise<HeterogeneousAgentScanMap> => {
  invalidateLoginShellPathCache();

  const entries = await Promise.all([
    ...HETEROGENEOUS_AGENT_CONFIGS.map(async (config) => {
      const status = await detectHeterogeneousCliCommand(config.type, config.defaultCommand);
      return [
        config.type,
        {
          available: status.available,
          version: status.version,
        } satisfies HeterogeneousAgentScanStatus,
      ] as const;
    }),
    ...EXTERNAL_AGENT_CONFIGS.map(async (config) => {
      const status = await probeExternalAgent(config.type);
      return [config.type, status] as const;
    }),
    ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(
      async (config) => [config.type, await probeLocalRuntime(config)] as const,
    ),
  ]);

  return Object.fromEntries(entries);
};
