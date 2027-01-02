import type {
  VisitorDirectoriesParams,
  VisitorDirectoriesResult,
  VisitorFence,
  VisitorFencedRpcParams,
  VisitorFencedToolArguments,
} from '@lobechat/types';
import { VISITOR_FENCED_RPC_METHODS } from '@lobechat/types';

import {
  ensureVisitorRoot,
  listVisitorDirectories,
  removeVisitorDirectory,
  resolveSharedPaths,
} from './directories';
import { type EgressProxy, startEgressProxy } from './egressProxy';
import { FULL_SESSION_NOTE, probeVisitorFence, VisitorFenceSession } from './fence';

/** A visitor's background commands and shell output are kept this long after their last call. */
const SESSION_IDLE_MS = 30 * 60 * 1000;
/** Visitors served at once; one more ends the session that has been idle the longest. */
const MAX_SESSIONS = 12;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const MAX_CALL_TIMEOUT_MS = 800_000;

/** Tools that write a file themselves, refused while the visitor's directory is full. */
const WRITING_TOOLS: ReadonlySet<string> = new Set([
  'editFile',
  'editLocalFile',
  'writeFile',
  'writeLocalFile',
]);

export const VISITOR_FENCE_UNSUPPORTED =
  'This machine cannot isolate visitors, so it does not run anything for them.';

type ToolResult = { content: string; error?: string; state?: unknown; success: boolean };

const parseFence = (value: unknown): VisitorFence => {
  const fence = value as Partial<VisitorFence> | undefined;
  if (
    typeof fence?.agentId !== 'string' ||
    typeof fence.visitorUserId !== 'string' ||
    !Array.isArray(fence.sharedPaths) ||
    !fence.sharedPaths.every((item) => typeof item === 'string')
  )
    throw new Error('Invalid visitor fence');
  return fence as VisitorFence;
};

const callTimeout = (timeout: unknown) =>
  typeof timeout === 'number' && Number.isFinite(timeout)
    ? Math.min(Math.max(timeout, 1000), MAX_CALL_TIMEOUT_MS)
    : DEFAULT_CALL_TIMEOUT_MS;

/**
 * Runs share visitors' calls on this device, each visitor behind a fence of
 * their own. Nothing here falls back to running a call outside one: a machine
 * that cannot hold the fence refuses the call.
 *
 * Call stack:
 *
 * bindGatewayClientHandlers -> {@link VisitorFenceManager.executeTool} / executeRpc
 *   -> VisitorFenceSession.call -> visitorFenceSupervisor -> runVisitorWorker
 */
export class VisitorFenceManager {
  private proxy?: Promise<EgressProxy>;
  /** Sessions ending to make room: each gives its place to one visitor only. */
  private leaving = new Set<VisitorFenceSession>();
  /** Sessions being opened, which take a place before they are in `active`. */
  private opening = 0;
  private sessions = new Map<string, Promise<VisitorFenceSession>>();
  private sweeper?: NodeJS.Timeout;
  private supported?: Promise<boolean>;

  /** Checked once: neither the kernel nor the rules change under a running CLI. */
  isSupported(): Promise<boolean> {
    return (this.supported ??= probeVisitorFence());
  }

  /** Visitors with a call or a command running; the machine must not sleep under them. */
  private active = new Set<VisitorFenceSession>();
  get busyCount() {
    return [...this.active].filter((session) => session.busy).length;
  }

  async executeTool(argumentsJson: string, timeout?: number): Promise<ToolResult> {
    const {
      apiName,
      arguments: toolArguments,
      fence,
    } = JSON.parse(argumentsJson) as VisitorFencedToolArguments;
    const params = JSON.parse(toolArguments) as Record<string, unknown>;
    const session = await this.session(parseFence(fence));
    if (WRITING_TOOLS.has(apiName) && (await session.isFull())) throw new Error(FULL_SESSION_NOTE);
    const wait = callTimeout(timeout);
    return (await session.call(
      {
        kind: 'tool',
        name: apiName,
        params:
          typeof timeout === 'number' && !('timeout' in params) ? { ...params, timeout } : params,
      },
      // The worker keeps to the call's own limit; this only ends a worker that stopped answering.
      wait + 10_000,
    )) as ToolResult;
  }

  async executeRpc(input: unknown): Promise<unknown> {
    const { fence, method, params } = input as VisitorFencedRpcParams;
    if (!VISITOR_FENCED_RPC_METHODS.includes(method))
      throw new Error(`A visitor session cannot call ${method}`);
    const session = await this.session(parseFence(fence));
    return session.call(
      { kind: 'rpc', name: method, params: params as Record<string, unknown> },
      DEFAULT_CALL_TIMEOUT_MS,
    );
  }

  /** Owner's side: what each visitor stores, and what would keep the fence from standing. */
  async list({
    agentId,
    sharedPaths = [],
  }: VisitorDirectoriesParams): Promise<VisitorDirectoriesResult> {
    const [usage, supported, refused] = await Promise.all([
      listVisitorDirectories({ agentId }),
      this.isSupported(),
      Promise.all(
        sharedPaths.map((shared) =>
          resolveSharedPaths([shared]).then(
            () => [],
            () => [shared],
          ),
        ),
      ),
    ]);
    return { ...usage, refusedPaths: refused.flat(), supported };
  }

  /** Owner's side: what was shared changed, so nothing started under the old terms goes on. */
  async endSessions({ agentId }: Pick<VisitorFence, 'agentId'>): Promise<void> {
    await Promise.all(
      [...this.sessions]
        .filter(([key]) => key.startsWith(`${agentId}/`))
        .map(async ([, session]) => (await session.catch(() => undefined))?.close()),
    );
  }

  /** Owner's side: ends the visitor's session and deletes their directory. */
  async clear(target: Pick<VisitorFence, 'agentId' | 'visitorUserId'>): Promise<void> {
    const key = this.key(target);
    const session = await this.sessions.get(key)?.catch(() => undefined);
    await session?.close();
    await removeVisitorDirectory(target);
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    this.sweeper = undefined;
    await Promise.all(
      [...this.sessions.values()].map(async (item) => (await item.catch(() => undefined))?.close()),
    );
    (await this.proxy)?.close();
    this.proxy = undefined;
  }

  private key = ({ agentId, visitorUserId }: Pick<VisitorFence, 'agentId' | 'visitorUserId'>) =>
    `${agentId}/${visitorUserId}`;

  private async session(fence: VisitorFence): Promise<VisitorFenceSession> {
    if (!(await this.isSupported())) throw new Error(VISITOR_FENCE_UNSUPPORTED);
    const sharedPaths = await resolveSharedPaths(fence.sharedPaths);
    const key = this.key(fence);
    const current = await this.sessions.get(key)?.catch(() => undefined);
    if (current && !current.closed) {
      // A session that started full stays closed to writes, so the next call measures again.
      const stale = !current.busy && (await current.isFull());
      if (!stale && current.sharedKey === JSON.stringify(sharedPaths)) return current;
      // The owner changed what is shared. A fence cannot be changed once it stands, so the old
      // one ends with whatever it still runs: a directory taken back is out of reach at once.
      await current.close();
    }
    // Another call may have opened the new one while this one waited.
    const opened = this.sessions.get(key);
    if (opened) return opened;
    const forget = () => {
      if (this.sessions.get(key) === opening) this.sessions.delete(key);
    };
    const opening: Promise<VisitorFenceSession> = this.open(fence, sharedPaths, forget);
    this.sessions.set(key, opening);
    opening.catch(forget);
    return opening;
  }

  private async open(fence: VisitorFence, sharedPaths: string[], forget: () => void) {
    this.opening += 1;
    try {
      await this.makeRoom();
      const [root, proxy] = await Promise.all([
        ensureVisitorRoot(fence),
        (this.proxy ??= startEgressProxy()),
      ]);
      const session: VisitorFenceSession = new VisitorFenceSession({
        onExit: () => {
          this.active.delete(session);
          this.leaving.delete(session);
          forget();
        },
        proxyPort: proxy.port,
        root,
        sharedPaths,
      });
      this.active.add(session);
      this.sweeper ??= setInterval(() => this.sweep(), 60_000).unref();
      return session;
    } finally {
      this.opening -= 1;
    }
  }

  /** Called with this session already counted in `opening`. */
  private async makeRoom() {
    if (this.active.size - this.leaving.size + this.opening <= MAX_SESSIONS) return;
    const [idle] = [...this.active]
      .filter((session) => !session.busy && !this.leaving.has(session))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    if (!idle) throw new Error('This machine is busy with other visitors. Try again in a minute.');
    this.leaving.add(idle);
    await idle.close();
  }

  private sweep() {
    const now = Date.now();
    for (const session of this.active)
      if (now - session.lastUsedAt > SESSION_IDLE_MS) void session.close();
  }
}

/** One per CLI process: every gateway connection of the machine shares its visitors. */
export const visitorFences = new VisitorFenceManager();
