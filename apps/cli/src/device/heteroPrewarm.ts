import { type ChildProcess, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveAgentCredentialSpawnEnv } from '@lobechat/device-control/agent-credentials';
import {
  buildClaudeCodeEntrypointEnv,
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  HETERO_PREWARM_TTL_MS,
  type PrewarmHeteroAgentParams,
  type PrewarmHeteroAgentResult,
  sanitizeDeviceAgentEnv,
  stripAllRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';
import {
  HeteroPrewarmHost,
  type PrewarmDispatchLaunch,
  type PrewarmSpareSpec,
} from '@lobechat/heterogeneous-agents/spawn';
import { resolveHeteroSpawnCwd } from '@lobechat/heterogeneous-agents/workingDirectory';

import { listTasks } from '../daemon/taskRegistry';
import { resolveCompileCacheDir } from '../utils/compileCache';
import { log } from '../utils/logger';
import { agentCredentialRootDir } from './agentCredentials';
import type { SpawnHeteroAgentRunParams } from './agentRun';

const shQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

let lhShimDir: string | undefined;

/**
 * A directory whose `lh` runs this connector's own CLI, put first on a spare's
 * PATH. A spare's agent finds its run identity in files written at the claim
 * (`LOBEHUB_RUN_CONTEXT_FILE`), which only an `lh` as new as this one reads;
 * an older `lh` elsewhere on PATH would ignore them and use the machine's own
 * server and sign-in instead. A cold run needs no shim: its env carries the
 * identity itself.
 */
const getLhShimDir = (): string => {
  if (lhShimDir) return lhShimDir;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lh-prewarm-'));
  const command = [process.execPath, ...process.execArgv, process.argv[1]];
  if (process.platform === 'win32') {
    const quoted = command.map((part) => `"${part}"`).join(' ');
    writeFileSync(path.join(dir, 'lh.cmd'), `@${quoted} %*\r\n`);
  } else {
    const shim = path.join(dir, 'lh');
    writeFileSync(shim, `#!/bin/sh\nexec ${command.map(shQuote).join(' ')} "$@"\n`);
    chmodSync(shim, 0o755);
  }
  lhShimDir = dir;
  return dir;
};

const withLhShim = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  return {
    ...env,
    [pathKey]: [getLhShimDir(), env[pathKey]].filter(Boolean).join(path.delimiter),
  };
};

const spawnSpare = (spec: PrewarmSpareSpec): ChildProcess =>
  spawn(
    process.execPath,
    [
      ...process.execArgv,
      process.argv[1],
      'hetero',
      'exec',
      '--type',
      'claude-code',
      '--prewarm',
      '--prewarm-ttl-ms',
      String(HETERO_PREWARM_TTL_MS),
      '--render',
      'none',
      '--cwd',
      spec.cwd,
      ...(spec.resumeSessionId ? ['--resume', spec.resumeSessionId] : []),
      ...(spec.permissionMode ? ['--prewarm-permission-mode', spec.permissionMode] : []),
      ...spec.args,
    ],
    {
      cwd: resolveHeteroSpawnCwd(spec.cwd),
      detached: true,
      env: {
        NODE_COMPILE_CACHE: resolveCompileCacheDir(),
        // No run yet: nothing of an ancestor run (this connector's own) may reach it.
        ...withLhShim(stripAllRunIdentity(process.env)),
        [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
        ...buildClaudeCodeEntrypointEnv(spec.claudeCodeEntrypoint),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    },
  );

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let host: HeteroPrewarmHost | undefined;
const getHost = () =>
  (host ??= new HeteroPrewarmHost({
    defaultCwd: () => process.cwd(),
    hasInstalledCredential: async () =>
      (await resolveAgentCredentialSpawnEnv('claude-code', { rootDir: agentCredentialRootDir() }))
        .kind !== 'none',
    // A run of the topic still going here: a spare would resume before its end.
    isTopicRunning: (topicId) =>
      listTasks().some((task) => task.topicId === topicId && isAlive(task.pid)),
    log: (message) => log.debug(message),
    spawnSpare,
    stdout: process.stdout,
  }));

const launchOf = (params: SpawnHeteroAgentRunParams): PrewarmDispatchLaunch => ({
  ...params,
  coldOnly:
    Object.keys(params.credentials ?? {}).length > 0 ||
    Boolean(params.brainExec) ||
    params.builtinTools === 'none' ||
    Boolean(params.callerTools?.length) ||
    Boolean(params.denyToolPermissions) ||
    params.runtimePrompt === 'none',
  usesCredential: !!(
    params.runCredential ||
    params.claudeAccountRouting ||
    params.handTools ||
    sanitizeDeviceAgentEnv(params.agentEnv)
  ),
});

/** Learn how this dispatch launches its agent, for the next spare. */
export const rememberAgentRunLaunch = (params: SpawnHeteroAgentRunParams): void =>
  getHost().remember(launchOf(params));

/**
 * Device RPC `prewarmHeteroAgent`: someone is about to message this agent, so
 * start (or keep alive) a Claude Code the next dispatch can claim.
 */
export const prewarmHeteroAgent = (
  params: PrewarmHeteroAgentParams,
): Promise<PrewarmHeteroAgentResult> => getHost().prewarm(params);

/**
 * Hand this dispatch to a matching spare. Resolves the wrapper process once it
 * acknowledged the run, or `undefined` to spawn cold.
 */
export const claimPrewarmedAgentRun = (
  params: SpawnHeteroAgentRunParams,
  input: unknown,
): Promise<ChildProcess | undefined> =>
  getHost().claim(launchOf(params), {
    identity: {
      agentId: params.agentId,
      assistantMessageId: params.assistantMessageId,
      jwt: params.jwt,
      operationId: params.operationId,
      serverUrl: params.serverUrl,
      topicId: params.topicId,
      workspaceId: params.workspaceId,
    },
    input,
  });

/**
 * Drop every spare (the connector is stopping). The `lh` shim stays: claimed
 * runs are detached and outlive the connector, and without it their `lh`
 * would fall through to whatever else is on PATH.
 */
export const disposeHeteroPrewarm = (): void => {
  host?.dispose();
};
