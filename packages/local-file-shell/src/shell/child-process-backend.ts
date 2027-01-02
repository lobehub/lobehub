import type { ChildProcess } from 'node:child_process';
import { execFileSync, spawn as spawnChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import treeKill from 'tree-kill';

import type {
  ShellBackend,
  ShellBackendCapabilities,
  ShellHandle,
  ShellLaunchCommand,
  ShellSpawnOptions,
} from './backend';

const KILL_SIGNAL: NodeJS.Signals = 'SIGKILL';

interface PosixDescendant {
  pgid?: number;
  pid: number;
}

function collectDescendants(
  rootPid: number,
  childrenByParent: Map<number, PosixDescendant[]>,
): PosixDescendant[] {
  const descendants: PosixDescendant[] = [];
  const visited = new Set<number>([rootPid]);
  // Breadth-first (parent-before-child) so a supervisor descendant cannot
  // respawn children between signals; reparenting to PID 1 does not matter
  // because the full descendant snapshot was already captured.
  const queue = [...(childrenByParent.get(rootPid) ?? [])];
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    if (visited.has(entry.pid)) continue;
    visited.add(entry.pid);
    descendants.push(entry);
    const children = childrenByParent.get(entry.pid);
    if (children) queue.push(...children);
  }
  return descendants;
}

/**
 * Walk `/proc` on Linux to find descendant PIDs of `rootPid` without spawning
 * `ps` (which is often absent in minimal Linux containers and causes `tree-kill`
 * to throw an uncaught `Error: spawn ps ENOENT`).
 */
function listLinuxDescendants(rootPid: number): PosixDescendant[] {
  const childrenByParent = new Map<number, PosixDescendant[]>();
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid <= 1) continue;
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
        // Format: "<pid> (<comm>) <state> <ppid> <pgrp> ..." — comm may contain spaces or parens.
        const closeParen = stat.lastIndexOf(')');
        if (closeParen === -1) continue;
        const fields = stat.slice(closeParen + 2).split(' ');
        const ppid = Number(fields[1]);
        const pgid = Number(fields[2]);
        if (!Number.isFinite(ppid) || pid === ppid) continue;
        const node: PosixDescendant = Number.isFinite(pgid) ? { pgid, pid } : { pid };
        const list = childrenByParent.get(ppid);
        if (list) list.push(node);
        else childrenByParent.set(ppid, [node]);
      } catch {
        // Process exited while scanning /proc
      }
    }
  } catch {
    return [];
  }
  return collectDescendants(rootPid, childrenByParent);
}

/**
 * Snapshot the process tree via `ps` on non-Linux POSIX (e.g. macOS, where
 * `/proc` does not exist) so descendants that called `setsid()` or moved to
 * another process group are still terminated. Uses `/bin/ps` on macOS (works
 * even with an empty `PATH`) and swallows any error so a missing `ps` binary
 * can never crash the host process.
 */
function listPsDescendants(rootPid: number): PosixDescendant[] {
  try {
    const psBinary = process.platform === 'darwin' ? '/bin/ps' : 'ps';
    const output = execFileSync(psBinary, ['-ax', '-o', 'pid=,ppid=,pgid='], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    const childrenByParent = new Map<number, PosixDescendant[]>();
    for (const line of output.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const pgid = Number(match[3]);
      if (pid <= 1 || pid === ppid) continue;
      const node: PosixDescendant = { pgid, pid };
      const list = childrenByParent.get(ppid);
      if (list) list.push(node);
      else childrenByParent.set(ppid, [node]);
    }
    return collectDescendants(rootPid, childrenByParent);
  } catch {
    return [];
  }
}

function listPosixDescendants(rootPid: number): PosixDescendant[] {
  return process.platform === 'linux' ? listLinuxDescendants(rootPid) : listPsDescendants(rootPid);
}

function signalProcess(pid: number, signal: NodeJS.Signals): 'ok' | 'esrch' | 'error' {
  try {
    process.kill(pid, signal);
    return 'ok';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'esrch' : 'error';
  }
}

/**
 * Non-interactive backend: a plain `child_process` with stdin bound to the
 * null device and stdout/stderr inherited straight into the output files.
 *
 * Nothing ever writes to a command's stdin here, so it must not be an open
 * pipe: a command that reads stdin (a `(y/N)` confirm, `read`, a CLI that falls
 * back to piped input) would wait on it until the shell timeout. With `ignore`
 * it reads EOF at once and fails or cancels instead of hanging.
 */
export class ChildProcessBackend implements ShellBackend {
  readonly capabilities: ShellBackendCapabilities = {
    interactive: false,
    persistent: false,
    streaming: false,
  };

  readonly name = 'child-process';

  private processes = new Map<string, ChildProcess>();
  private exited = new Set<string>();

  private groupExited(child: ChildProcess): boolean {
    if (!child.pid) return child.exitCode !== null || child.signalCode !== null;
    try {
      process.kill(process.platform === 'win32' ? child.pid : -child.pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  }

  /**
   * @param spawnProcess - spawn implementation; a caller can pass one that
   *   registers each process with a tracker. Defaults to `child_process.spawn`.
   */
  constructor(private readonly spawnProcess: typeof spawnChildProcess = spawnChildProcess) {}

  spawn(
    { cmd, args }: ShellLaunchCommand,
    { cwd, env, outputFiles, shellId }: ShellSpawnOptions,
  ): ShellHandle {
    const childProcess = this.spawnProcess(cmd, args, {
      cwd,
      detached: process.platform !== 'win32',
      env: env as NodeJS.ProcessEnv,
      shell: false,
      stdio: ['ignore', outputFiles.stdout.fd, outputFiles.stderr.fd],
      // The Electron main process is a GUI process without a console, so on
      // Windows spawning a console program (powershell.exe / cmd.exe) allocates
      // a new console window that flashes up for every command. windowsHide
      // defaults to false in Node, so it must be set explicitly.
      windowsHide: true,
    });
    this.processes.set(shellId, childProcess);
    childProcess.once('close', () => {
      // POSIX can probe the whole group after the parent exits. Windows cannot
      // infer descendant exit from the parent alone; require taskkill's acknowledgement.
      if (process.platform !== 'win32' && this.groupExited(childProcess)) this.exited.add(shellId);
    });

    return childProcess;
  }

  kill(shellId: string): void {
    const childProcess = this.processes.get(shellId);
    if (!childProcess) throw new Error(`Shell ID ${shellId} not found`);

    if (childProcess.pid) {
      if (process.platform === 'win32') {
        treeKill(childProcess.pid, KILL_SIGNAL, () => {});
        return;
      }
      // On POSIX, spawn() uses `detached: true`, so the child leads its own
      // process group (PGID === pid). Snapshot descendants first (via `/proc`
      // on Linux to avoid `ps` ENOENT in minimal containers, and `/bin/ps` on
      // macOS / other POSIX) so grandchildren that called `setsid()` or moved
      // to another process group are still terminated alongside `-pid`.
      const descendants = listPosixDescendants(childProcess.pid);
      const groupResult = signalProcess(-childProcess.pid, KILL_SIGNAL);
      for (const descendant of descendants) {
        if (descendant.pid <= 1) continue;
        if (descendant.pgid === descendant.pid && descendant.pgid !== childProcess.pid) {
          signalProcess(-descendant.pid, KILL_SIGNAL);
        }
        signalProcess(descendant.pid, KILL_SIGNAL);
      }
      if (groupResult === 'ok') return;
      if (groupResult === 'esrch') {
        // Fallback if the process was not a process-group leader.
        signalProcess(childProcess.pid, KILL_SIGNAL);
        return;
      }
    }

    childProcess.kill(KILL_SIGNAL);
  }

  release(shellId: string): void {
    this.processes.delete(shellId);
    this.exited.delete(shellId);
  }

  async terminate(shellId: string): Promise<boolean> {
    if (this.exited.has(shellId)) return true;
    const child = this.processes.get(shellId);
    if (!child) return false;
    if (process.platform === 'win32') {
      // A missing parent alone cannot prove that its descendants have exited.
      if (!child.pid || this.groupExited(child)) return false;
      const killed = await new Promise<boolean>((resolve) =>
        treeKill(child.pid!, KILL_SIGNAL, (error) => resolve(!error)),
      );
      if (!killed) return false;
    } else {
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        if (this.groupExited(child)) break;
        if (!child.pid) return false;
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
        const deadline = Date.now() + 1000;
        while (!this.groupExited(child) && Date.now() < deadline) await delay(25);
      }
    }
    if (!this.groupExited(child)) return false;
    this.exited.add(shellId);
    return true;
  }
}
