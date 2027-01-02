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
import type { CliCommandStatus, HeterogeneousDetectOptions } from '../spawn/resolveCliCommand';
import {
  detectHeterogeneousCliCommand,
  detectValidatedCommandCandidates,
  invalidateLoginShellPathCache,
  locateUserCommand,
  resolveUserSpawnPath,
} from '../spawn/resolveCliCommand';
import {
  findWslCommandCandidates,
  isWslCommand,
  parseWslCommand,
  WSL_NOTIFY_COMMAND,
} from '../spawn/wsl';
import { canInstallAgentCli, canSelfUpdateAgentCli } from './agentCliJob';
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
      notifyCommand?: string;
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

const prepareExternalAgentPresetSpawn = async (
  status: CliCommandStatus & { path: string },
  args: string[],
  baseEnv: NodeJS.ProcessEnv,
  notifyPath?: string,
): Promise<ExternalAgentSpawnPlan> => {
  const env = buildExternalAgentEnvironment(status, baseEnv);
  const plan = isWslCommand(status.path)
    ? await resolveCliSpawnPlan(status.path, args, env, {
        additionalBinaryPath: notifyPath,
        translatePaths: false,
      })
    : await resolveCliSpawnPlan(status.path, args, env);
  if (isUnresolvedWindowsShim(plan.command)) {
    throw new Error('The Windows command shim cannot be launched directly');
  }
  return { ...plan, env: plan.env ?? env };
};

const canPrepareExternalAgentPreset = async (
  status: CliCommandStatus,
  baseEnv: NodeJS.ProcessEnv,
  notifyPath?: string,
): Promise<boolean> => {
  if (!status.available || !status.path) return false;
  try {
    await prepareExternalAgentPresetSpawn(
      { ...status, path: status.path },
      [],
      baseEnv,
      notifyPath,
    );
    return true;
  } catch {
    return false;
  }
};

interface ExternalAgentPresetResolution {
  notifyPath?: string;
  status: CliCommandStatus;
}

const findWslNotifyPath = async (
  candidates: string[],
  distro: string,
): Promise<string | undefined> => {
  for (const candidate of candidates) {
    const command = parseWslCommand(candidate);
    if (!command || command.distro !== distro) continue;

    try {
      const plan = await prepareExternalAgentPresetSpawn(
        { available: true, path: candidate },
        ['notify', '--help'],
        process.env,
      );
      const { stderr, stdout } = await executeSpawnPlan(plan);
      const help = `${stdout}\n${stderr}`;
      if (
        [`Usage: ${WSL_NOTIFY_COMMAND} notify`, '--topic', '--message-id', '--json'].every(
          (marker) => help.includes(marker),
        )
      ) {
        return command.linuxPath;
      }
    } catch {
      // An older or broken CLI may shadow a working callback in the same distro.
    }
  }
};

const resolveExternalAgentPreset = async (
  type: string,
  baseEnv: NodeJS.ProcessEnv,
  { wslScope }: HeterogeneousDetectOptions = {},
): Promise<ExternalAgentPresetResolution> => {
  const config = getExternalAgentPreset(type);
  if (!config) return { status: { available: false, error: `Unknown external agent: ${type}` } };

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

  const native = await detectValidatedCommandCandidates(
    getExternalAgentCommandCandidates(config),
    validation,
  );
  if (await canPrepareExternalAgentPreset(native, baseEnv)) return { status: native };

  const candidates = await findWslCommandCandidates(config.cli.command, { scope: wslScope });
  let notifyCandidates: string[] | undefined;
  const notifyPaths = new Map<string, string | undefined>();
  let missingNotifyDistro: string | undefined;

  for (const candidate of candidates) {
    const wsl = parseWslCommand(candidate);
    if (!wsl) continue;
    const status = await detectValidatedCommandCandidates([candidate], validation);
    if (!status.available) continue;

    let notifyPath: string | undefined;
    if (config.invocation.reply === 'notify') {
      notifyCandidates ??= await findWslCommandCandidates(WSL_NOTIFY_COMMAND, { scope: wslScope });
      if (!notifyPaths.has(wsl.distro)) {
        notifyPaths.set(wsl.distro, await findWslNotifyPath(notifyCandidates, wsl.distro));
      }
      notifyPath = notifyPaths.get(wsl.distro);
      if (!notifyPath) {
        missingNotifyDistro ??= wsl.distro;
        continue;
      }
    }

    if (await canPrepareExternalAgentPreset(status, baseEnv, notifyPath))
      return { notifyPath, status };
  }

  return {
    status: {
      available: false,
      error: missingNotifyDistro
        ? `${config.title} needs ${WSL_NOTIFY_COMMAND} notify in its WSL distro. Install ${WSL_NOTIFY_COMMAND} in ${missingNotifyDistro} and rescan.`
        : `${type} was not found or failed validation`,
    },
  };
};

/** Detection and capability checks use the same launch validation as task execution. */
export const resolveExternalAgentCommand = async (
  type: string,
  options: HeterogeneousDetectOptions = {},
): Promise<CliCommandStatus> =>
  (await resolveExternalAgentPreset(type, process.env, options)).status;

/** @deprecated Use `resolveExternalAgentCommand`. */
export const resolveRemotePlatformCommand = resolveExternalAgentCommand;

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
  const env = { ...baseEnv };
  const { notifyPath, status } = await resolveExternalAgentPreset(type, env);
  if (!status.available || !status.path) {
    return {
      available: false,
      error: status.error ?? `${type} was not found or failed validation`,
    };
  }

  const validated = { ...status, path: status.path };
  const prepareSpawn = (args: string[]) =>
    prepareExternalAgentPresetSpawn(validated, args, env, notifyPath);

  return {
    available: true,
    execute: async (args, options) => executeSpawnPlan(await prepareSpawn(args), options?.timeout),
    ...(notifyPath && { notifyCommand: `'${notifyPath.replaceAll("'", `'"'"'`)}'` }),
    prepareSpawn,
    version: status.version,
  };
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
          // Why a found install was rejected (timed out, wrong binary), so the
          // scan can say it instead of a bare "not installed".
          ...(!status.available && status.error && { reason: status.error }),
          ...(canInstallAgentCli(config.type, status) && { installable: true }),
          ...((await canSelfUpdateAgentCli(config.type, status)) && { updatable: true }),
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
