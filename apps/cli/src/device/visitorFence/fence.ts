import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import { log } from '../../utils/logger';
import { VISITOR_DISK_LIMIT_BYTES } from './directories';
import { visitorFenceSupervisor } from './supervisor';
import type { VisitorWorkerMessage, VisitorWorkerRequest } from './worker';

const PYTHON = '/usr/bin/python3';
const PYTHON_ARGS = ['-I', '-S', '-c', visitorFenceSupervisor];

/** Programs, libraries and the public parts of the system's configuration. */
const SYSTEM_PATHS = [
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  ...[
    'alternatives',
    'bash.bashrc',
    'ca-certificates',
    'ca-certificates.conf',
    'debian_version',
    'fonts',
    'gai.conf',
    'group',
    'host.conf',
    'hosts',
    'inputrc',
    'ld.so.cache',
    'ld.so.conf',
    'ld.so.conf.d',
    'localtime',
    'magic',
    'mime.types',
    'nsswitch.conf',
    'os-release',
    'passwd',
    'profile',
    'profile.d',
    'python3',
    'python3.11',
    'python3.12',
    'python3.13',
    'python3.14',
    'services',
    'ssl',
    'terminfo',
    'timezone',
  ].map((name) => `/etc/${name}`),
  // No /proc as a whole: it names every process of the machine, with its command line.
  '/proc/cpuinfo',
  '/proc/filesystems',
  '/proc/loadavg',
  '/proc/meminfo',
  '/proc/stat',
  '/proc/uptime',
  '/proc/version',
  '/sys/devices/system/cpu',
];

const DEVICE_PATHS = ['/dev/null', '/dev/zero', '/dev/full', '/dev/random', '/dev/urandom'];

const MIB = 1024 ** 2;

/** What one visitor may use of the machine at a time. */
export const visitorFenceLimits = (totalMemory = os.totalmem()) => ({
  /** Of one process; a build or a render fits, an endless loop ends. */
  cpuSeconds: 60 * 60,
  disk: VISITOR_DISK_LIMIT_BYTES,
  /** Free space of the machine no visitor may take. */
  diskReserve: 2 * 1024 * MIB,
  memory: Math.round(Math.max(768 * MIB, Math.min(2048 * MIB, totalMemory / 4))),
  processes: 128,
});

const FULL_NOTE = `This visitor directory is full (${VISITOR_DISK_LIMIT_BYTES / 1024 ** 3} GB), or this machine has no space left for visitors.`;
/** For a session that started full, whose failed writes say only "Permission denied". */
export const FULL_SESSION_NOTE = `${FULL_NOTE} Until files that are no longer needed are deleted, a call can only read and delete.`;

const LIMIT_NOTES = {
  disk: `${FULL_NOTE} The running commands were stopped. Delete files that are no longer needed, then try again.`,
  memory:
    'The running commands used more memory than a visitor session may have and were stopped. Process the data in smaller parts.',
  processes:
    'The running commands started more processes than a visitor session may have and were stopped.',
} as const;

type LimitKind = keyof typeof LIMIT_NOTES;

/** Largest single message accepted from inside the fence: an exported file in base64. */
const MAX_MESSAGE_BYTES = 64 * MIB;
const MAX_STDERR_BYTES = 4096;

/** The CLI this process runs, as the fenced worker starts it. */
export const cliLaunch = () => {
  const entrypoint = process.argv[1];
  if (!entrypoint) throw new Error('CLI entrypoint is unavailable for the visitor fence');
  const entry = realpathSync(entrypoint);
  // The bundle reads its own package.json, so the package it belongs to is readable, and no
  // directory above that.
  let packageRoot = path.dirname(entry);
  for (let dir = packageRoot; dir !== path.dirname(dir); dir = path.dirname(dir))
    if (existsSync(path.join(dir, 'package.json'))) {
      packageRoot = dir;
      break;
    }
  return { entrypoint: entry, node: realpathSync(process.execPath), packageRoot };
};

/**
 * Whether the `fetch` of this Node follows `NODE_USE_ENV_PROXY`. Without it the tools that
 * download, such as a skill, cannot leave the fence.
 */
export const fetchesThroughProxy = (version: string): boolean => {
  const [major, minor] = version.split('.').map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
};

/**
 * Whether this machine can hold the fence. Runs the real rules once against a
 * file they must refuse, a socket, a port and a signal, so a kernel that takes
 * the rules without enforcing them does not pass.
 */
export const probeVisitorFence = async (): Promise<boolean> => {
  if (process.platform !== 'linux' || !fetchesThroughProxy(process.versions.node)) return false;
  let scratch: string | undefined;
  try {
    scratch = await mkdtemp(path.join(os.tmpdir(), 'visitor-fence-'));
    const root = path.join(scratch, 'root');
    const canary = path.join(scratch, 'canary');
    await mkdir(root);
    await writeFile(canary, 'canary');
    const policy = {
      canary,
      devicePaths: DEVICE_PATHS,
      probe: true,
      proxyPort: 40_001,
      readPaths: [],
      root,
      systemPaths: SYSTEM_PATHS,
    };
    return await new Promise<boolean>((resolve) => {
      const child = spawn(PYTHON, PYTHON_ARGS, {
        env: { LANG: 'C.UTF-8' } as unknown as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 5000,
      });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.on('error', () => resolve(false));
      child.on('close', () => resolve(output === 'supported'));
      child.stdin.on('error', () => {});
      child.stdin.end(`${JSON.stringify(policy)}\n`);
    });
  } catch {
    return false;
  } finally {
    if (scratch) await rm(scratch, { force: true, recursive: true });
  }
};

export interface VisitorFenceSessionOptions {
  onExit: () => void;
  proxyPort: number;
  root: string;
  /** Resolved shared directories (`resolveSharedPaths`). */
  sharedPaths: string[];
}

/** What the supervisor holds the worker to; it receives this as its first line of input. */
export const visitorFencePolicy = ({
  proxyPort,
  root,
  sharedPaths,
}: Pick<VisitorFenceSessionOptions, 'proxyPort' | 'root' | 'sharedPaths'>) => {
  const { entrypoint, node, packageRoot } = cliLaunch();
  const proxy = `http://127.0.0.1:${proxyPort}`;
  return {
    argv: [node, entrypoint, 'visitor-worker'],
    devicePaths: DEVICE_PATHS,
    // Built from nothing: the machine's own environment holds its sign-in and the owner's keys.
    env: {
      ALL_PROXY: proxy,
      // The system's git configuration is the machine owner's, and git stops on one it may not read.
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: root,
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      LANG: 'C.UTF-8',
      LOGNAME: 'visitor',
      NODE_USE_ENV_PROXY: '1',
      PATH: `${path.join(root, '.local/bin')}:/usr/local/bin:/usr/bin:/bin`,
      SHELL: '/bin/bash',
      TMPDIR: path.join(root, '.tmp'),
      USER: 'visitor',
      all_proxy: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
    },
    limits: visitorFenceLimits(),
    proxyPort,
    readPaths: [packageRoot, node, ...sharedPaths],
    root,
    systemPaths: SYSTEM_PATHS,
  };
};

interface PendingCall {
  reject: (error: Error) => void;
  resolve: (data: unknown) => void;
}

/** The fence of one visitor, with the worker behind it. */
export class VisitorFenceSession {
  activeShells = 0;
  closed = false;
  lastUsedAt = Date.now();
  readonly sharedKey: string;

  private child: ChildProcess;
  private full = false;
  private limit?: LimitKind;
  private markReady!: () => void;
  private readonly ready = new Promise<void>((resolve) => {
    this.markReady = resolve;
  });
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private stderr = '';

  constructor({ onExit, proxyPort, root, sharedPaths }: VisitorFenceSessionOptions) {
    this.sharedKey = JSON.stringify(sharedPaths);
    const policy = visitorFencePolicy({ proxyPort, root, sharedPaths });
    this.child = spawn(PYTHON, PYTHON_ARGS, {
      cwd: '/',
      env: { LANG: 'C.UTF-8' } as unknown as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    this.child.stdin!.on('error', () => {});
    this.child.stdin!.write(`${JSON.stringify(policy)}\n`);
    this.readLines(this.child.stdout!, (event) => this.onSupervisorEvent(event));
    this.readLines(this.channel, (message) => this.onWorkerMessage(message));
    this.channel.on('error', () => {});
    this.child.stderr!.on('data', (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-MAX_STDERR_BYTES);
    });
    this.child.on('error', (error) => this.finish(error.message));
    this.child.on('close', () => this.finish());
    this.onExit = onExit;
  }

  private onExit: () => void;

  private get channel(): Duplex {
    return this.child.stdio[3] as Duplex;
  }

  get busy() {
    return this.pending.size > 0 || this.activeShells > 0;
  }

  /**
   * Whether this session started with no space left, so that it only reads and deletes; one that
   * fills up later is ended. Known once the supervisor's first line arrives.
   */
  async isFull(): Promise<boolean> {
    await this.ready;
    return this.full;
  }

  async call(request: Omit<VisitorWorkerRequest, 'id'>, timeoutMs: number): Promise<unknown> {
    if (this.closed) throw new Error('The visitor session has ended. Try again.');
    this.lastUsedAt = Date.now();
    this.limit = undefined;
    const id = this.nextId++;
    this.child.stdin!.write('\n');
    let timer: NodeJS.Timeout | undefined;
    try {
      const data = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { reject, resolve });
        timer = setTimeout(
          () => reject(new Error(`The call timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        this.channel.write(`${JSON.stringify({ ...request, id })}\n`);
      });
      return this.withLimitNote(data);
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
      this.lastUsedAt = Date.now();
      if (!this.closed) this.child.stdin!.write('\n');
    }
  }

  /** Ends everything behind the fence. The supervisor does it when its input closes. */
  async close(): Promise<void> {
    if (this.closed) return;
    const exited = new Promise<void>((resolve) => this.child.once('close', () => resolve()));
    this.child.stdin!.end();
    const force = setTimeout(() => this.child.kill('SIGTERM'), 3000);
    await exited;
    clearTimeout(force);
  }

  private withLimitNote(data: unknown): unknown {
    const note = this.limit ? LIMIT_NOTES[this.limit] : this.full && FULL_SESSION_NOTE;
    if (!note || !data || typeof data !== 'object' || !('content' in data)) return data;
    const { content } = data as { content?: unknown };
    return { ...data, content: `${content ?? ''}\n\n${note}`.trim() };
  }

  private onSupervisorEvent(event: Record<string, unknown>) {
    if (event.event === 'ready') {
      this.full = event.full === true;
      this.markReady();
    }
    if (event.event === 'limit' && String(event.kind) in LIMIT_NOTES)
      this.limit = event.kind as LimitKind;
  }

  // Everything here was written behind the fence: it can answer only this session's own calls.
  private onWorkerMessage(message: Record<string, unknown>) {
    const { activeShells, id, result } = message as Partial<
      Extract<VisitorWorkerMessage, { id: number }> & { activeShells: number }
    >;
    if (typeof activeShells === 'number') this.activeShells = Math.max(0, activeShells);
    const call = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (!call || !result) return;
    if (result.success) call.resolve(result.data);
    else call.reject(new Error(String(result.error ?? 'The call failed')));
  }

  private readLines(
    stream: NodeJS.ReadableStream,
    handle: (value: Record<string, unknown>) => void,
  ) {
    let parts: Buffer[] = [];
    let size = 0;
    stream.on('data', (chunk: Buffer) => {
      let rest = chunk;
      let end = rest.indexOf(10);
      while (end !== -1) {
        const line = Buffer.concat([...parts, rest.subarray(0, end)]).toString('utf8');
        parts = [];
        size = 0;
        rest = rest.subarray(end + 1);
        end = rest.indexOf(10);
        try {
          const value = JSON.parse(line);
          if (value && typeof value === 'object') handle(value);
        } catch {
          // Not one of ours: a command wrote to the channel. Its own call then times out.
        }
      }
      if (rest.length > 0) parts.push(rest);
      size += rest.length;
      if (size > MAX_MESSAGE_BYTES) void this.close();
    });
  }

  private finish(reason?: string) {
    if (this.closed) return;
    this.closed = true;
    this.markReady();
    this.activeShells = 0;
    const detail = reason || this.stderr.trim();
    // For the machine's owner. The visitor is told only that it ended: the detail names paths
    // of the machine.
    if (detail && !this.limit) log.warn(`Visitor session ended: ${detail}`);
    const message = this.limit
      ? LIMIT_NOTES[this.limit]
      : 'The visitor session ended before the call finished. Try again.';
    for (const call of this.pending.values()) call.reject(new Error(message));
    this.pending.clear();
    this.onExit();
  }
}
