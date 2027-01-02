import type { ChildProcess } from 'node:child_process';
import { spawn as spawnChildProcess } from 'node:child_process';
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

/**
 * Walk `/proc` on Linux to find descendant PIDs of `rootPid` without spawning
 * `ps` (which is often absent in minimal Linux containers and causes `tree-kill`
 * to throw an uncaught `Error: spawn ps ENOENT`). Returns descendants in
 * bottom-up order so children are signalled before parents; empty on non-Linux
 * or if `/proc` is unavailable.
 */
function listLinuxDescendants(rootPid: number): number[] {
  if (process.platform !== 'linux') return [];
  const childrenByParent = new Map<number, number[]>();
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
        // Format: "<pid> (<comm>) <state> <ppid> ..." — comm may contain spaces or parens.
        const closeParen = stat.lastIndexOf(')');
        if (closeParen === -1) continue;
        const fields = stat.slice(closeParen + 2).split(' ');
        const ppid = Number(fields[1]);
        if (!Number.isFinite(ppid)) continue;
        const list = childrenByParent.get(ppid);
        if (list) list.push(pid);
        else childrenByParent.set(ppid, [pid]);
      } catch {
        // Process exited while scanning /proc
      }
    }
  } catch {
    return [];
  }
  const descendants: number[] = [];
  const visit = (pid: number) => {
    for (const child of childrenByParent.get(pid) ?? []) {
      visit(child);
      descendants.push(child);
    }
  };
  visit(rootPid);
  return descendants;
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
      // process group (PGID === pid). Collect any Linux /proc descendants first
      // (covers grandchildren that called setsid()), then signal `-pid` directly
      // via the kernel without spawning `ps` (which is absent in minimal Linux
      // containers and causes `tree-kill` to crash the daemon with ENOENT).
      const descendants = listLinuxDescendants(childProcess.pid);
      const groupResult = signalProcess(-childProcess.pid, KILL_SIGNAL);
      for (const descendant of descendants) signalProcess(descendant, KILL_SIGNAL);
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
