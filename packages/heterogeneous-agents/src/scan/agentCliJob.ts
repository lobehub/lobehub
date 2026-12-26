import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { platform } from 'node:os';

import type { LocalHeterogeneousAgentType } from '../config';
import {
  getHeterogeneousAgentConfig,
  getHeterogeneousAgentRemoteInstall,
  getHeterogeneousAgentUpdate,
} from '../config';
import { resolveCliSpawnPlan } from '../spawn/cliSpawn';
import type { CliCommandStatus } from '../spawn/resolveCliCommand';
import {
  detectHeterogeneousCliCommand,
  invalidateLoginShellPathCache,
  resolveUserSpawnPath,
} from '../spawn/resolveCliCommand';
import { runInstallCommand } from './runInstallCommand';
import type { HeterogeneousAgentCliJob, HeterogeneousAgentCliJobAction } from './types';

/**
 * Host-side install and update of an agent CLI, behind the
 * `startHeterogeneousAgentCliJob` / `getHeterogeneousAgentCliJob` device RPCs.
 * Node-only, like `scanHost`: import it through its dedicated subpath
 * (`@lobechat/heterogeneous-agents/agentCliJob`), never from a browser bundle.
 *
 * The caller names only an agent type and an action. What runs for them comes
 * from this host's own copy of the agent's descriptor, so the RPC can never
 * carry a command. The job runs in the background; the host keeps the latest
 * one per agent type in memory, which the caller polls.
 */

const UPDATE_TIMEOUT_MS = 10 * 60_000;
/** An installer downloads over 100 MB, which a slow connection takes long to do. */
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const OUTPUT_TAIL_LENGTH = 2000;

/** Install trees a package manager owns; the CLI's own updater cannot replace them. */
const PACKAGE_MANAGER_PATH_MARKERS = ['/Caskroom/', '/Cellar/'];

const isPackageManagerInstall = async (commandPath: string): Promise<boolean> => {
  const resolved = await realpath(commandPath).catch(() => commandPath);
  return PACKAGE_MANAGER_PATH_MARKERS.some((marker) => resolved.includes(marker));
};

/**
 * Whether this host can update the CLI that `status` found in place: the agent
 * declares a self-update command, and no package manager (Homebrew) owns the
 * install.
 */
export const canSelfUpdateAgentCli = async (
  type: string,
  status: CliCommandStatus,
): Promise<boolean> => {
  if (!getHeterogeneousAgentUpdate(type)?.selfUpdateArgs) return false;
  if (!status.available || !status.path) return false;
  return !(await isPackageManagerInstall(status.path));
};

/** The built-in command that installs `type` on this host's OS, when there is one. */
const getInstallCommand = (type: string): string | undefined => {
  const install = getHeterogeneousAgentRemoteInstall(type);
  return install?.platforms.includes(platform()) ? install.command : undefined;
};

/** Whether this host can install the CLI of `type`, which `status` did not find. */
export const canInstallAgentCli = (type: string, status: CliCommandStatus): boolean =>
  !status.available && !!getInstallCommand(type);

const jobs = new Map<string, HeterogeneousAgentCliJob>();

const tail = (output: string) => output.trim().slice(-OUTPUT_TAIL_LENGTH);

const runSelfUpdate = (command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { encoding: 'utf8', env, timeout: UPDATE_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          resolve();
          return;
        }
        reject(new Error(tail(`${stdout}\n${stderr}`) || error.message));
      },
    );
  });

/** Detect the CLI as it is now, not with the PATH read before an installer changed it. */
const detectAfresh = (type: LocalHeterogeneousAgentType, defaultCommand: string) => {
  invalidateLoginShellPathCache();
  return detectHeterogeneousCliCommand(type, defaultCommand);
};

const runUpdate = async (type: LocalHeterogeneousAgentType, defaultCommand: string) => {
  const before = await detectHeterogeneousCliCommand(type, defaultCommand);
  const selfUpdateArgs = getHeterogeneousAgentUpdate(type)?.selfUpdateArgs;
  if (!selfUpdateArgs || !(await canSelfUpdateAgentCli(type, before)) || !before.path) {
    throw new Error('This CLI cannot be updated in place on this device');
  }
  jobs.set(type, { ...jobs.get(type)!, fromVersion: before.version });

  const env = {
    ...process.env,
    ...(before.resolvedPathEnv && { PATH: before.resolvedPathEnv }),
  };
  const plan = await resolveCliSpawnPlan(before.path, [...selfUpdateArgs], env);
  await runSelfUpdate(plan.command, plan.args, plan.env ?? env);

  return (await detectAfresh(type, defaultCommand)).version;
};

const runInstall = async (type: LocalHeterogeneousAgentType, defaultCommand: string) => {
  // Installed since the caller's last scan, or by another client on this machine.
  const before = await detectAfresh(type, defaultCommand);
  if (before.available) return before.version;

  const command = getInstallCommand(type);
  if (!command) throw new Error('This CLI cannot be installed remotely on this device');
  const output = await runInstallCommand(command, {
    env: { ...process.env, PATH: await resolveUserSpawnPath() },
    timeoutMs: INSTALL_TIMEOUT_MS,
  });

  const after = await detectAfresh(type, defaultCommand);
  // An installer can exit cleanly without leaving a CLI that runs. Its last lines say why.
  if (!after.available) {
    throw new Error(
      [output, `The installer finished, but \`${defaultCommand}\` still cannot be run`]
        .filter(Boolean)
        .join('\n'),
    );
  }
  return after.version;
};

/** The latest install or update of `type` on this host, or `null` when none has run. */
export const getAgentCliJob = (type: string): HeterogeneousAgentCliJob | null =>
  jobs.get(type) ?? null;

/**
 * Start installing or updating `type` in the background and return its job. A
 * second call while one runs returns that job instead of starting another.
 */
export const startAgentCliJob = (
  type: string,
  action: HeterogeneousAgentCliJobAction,
): HeterogeneousAgentCliJob => {
  const current = jobs.get(type);
  if (current?.status === 'running') return current;

  const config = getHeterogeneousAgentConfig(type);
  const supported =
    action === 'install'
      ? !!getInstallCommand(type)
      : action === 'update' && !!getHeterogeneousAgentUpdate(type)?.selfUpdateArgs;
  if (!config || !supported) throw new Error(`${type} does not support remote ${action}`);

  const job: HeterogeneousAgentCliJob = {
    action,
    agentType: type,
    startedAt: Date.now(),
    status: 'running',
  };
  jobs.set(type, job);

  const run = action === 'install' ? runInstall : runUpdate;
  void run(config.type, config.defaultCommand).then(
    (version) => {
      jobs.set(type, { ...jobs.get(type)!, finishedAt: Date.now(), status: 'succeeded', version });
    },
    (error: unknown) => {
      jobs.set(type, {
        ...jobs.get(type)!,
        error: error instanceof Error ? error.message : String(error),
        finishedAt: Date.now(),
        status: 'failed',
      });
    },
  );

  return job;
};
