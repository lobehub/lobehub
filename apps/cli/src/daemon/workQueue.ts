/** Work that enters the queue here and leaves it when it settles or its time is up. */
type HeldWork = 'completion report' | 'exec session' | 'request' | 'tool session';
/** Work that outlives the request that started it; the manager that owns it knows when it ends. */
type OwnedWork = 'agent run' | 'shell' | 'terminal' | 'tunnel';
export type WorkKind = HeldWork | OwnedWork;

const CLOSED_MESSAGE = 'The CLI is updating or restarting. Retry after it reconnects.';

/**
 * Everything that would be cut if this process ended now, across all its gateway connections.
 *
 * A CLI update replaces the daemon by itself only through {@link tryClose}, so only while the
 * queue is empty. Anything new the daemon runs belongs in here, or an update cuts it: `run`,
 * `hold` or `keepFor` for work done in this process, an {@link OwnedWork} count for work a manager tracks.
 */
export class WorkQueue {
  private readonly held = new Map<symbol, HeldWork>();
  private readonly keptUntil = new Map<HeldWork, number>();
  private isClosed = false;

  constructor(private readonly owned: Record<OwnedWork, () => number>) {}

  /** New work is refused: this process is about to be replaced. */
  get closed(): boolean {
    return this.isClosed;
  }

  /** How much of these kinds is running. */
  count(...kinds: WorkKind[]): number {
    const held = this.heldWork().filter((kind) => kinds.includes(kind)).length;
    return (Object.keys(this.owned) as OwnedWork[])
      .filter((kind) => kinds.includes(kind))
      .reduce((total, kind) => total + this.owned[kind](), held);
  }

  /** The kinds of work running now; empty when nothing is. */
  running(): WorkKind[] {
    const owned = (Object.keys(this.owned) as OwnedWork[]).filter((kind) => this.owned[kind]() > 0);
    return [...new Set<WorkKind>([...this.heldWork(), ...owned])].sort();
  }

  /** Queues work that is already under way; call the result when it ends. */
  hold(kind: HeldWork): () => void {
    const entry = Symbol(kind);
    this.held.set(entry, kind);
    return () => void this.held.delete(entry);
  }

  /** Queues one entry of this kind until `ms` from now; a later call moves its end. */
  keepFor(kind: HeldWork, ms: number) {
    this.keptUntil.set(kind, Date.now() + ms);
  }

  /** Runs new work in the queue; refused once the queue is closed. */
  async run<T>(kind: HeldWork, action: () => Promise<T>): Promise<T> {
    if (this.isClosed) throw new Error(CLOSED_MESSAGE);
    const release = this.hold(kind);
    try {
      return await action();
    } finally {
      release();
    }
  }

  /** Closes the queue if it is empty; false while anything runs or it is closed already. */
  tryClose(): boolean {
    if (this.isClosed || this.running().length > 0) return false;
    this.isClosed = true;
    return true;
  }

  /** Closes the queue whatever runs, for a restart someone asked for. */
  close() {
    this.isClosed = true;
  }

  open() {
    this.isClosed = false;
  }

  private heldWork(): HeldWork[] {
    const kept = [...this.keptUntil].filter(([, until]) => until > Date.now());
    return [...this.held.values(), ...kept.map(([kind]) => kind)];
  }
}
