import type { SlidesProposalDecision } from '@lobechat/types';

export type DeckSaveStatus = 'conflict' | 'dirty' | 'error' | 'saved' | 'saving';

interface PendingSave {
  accepted: string[];
  bytes: Uint8Array;
}

export interface DeckSaverOptions {
  /** Quiet time after a change before it is sent. */
  delayMs?: number;
  fileId: string;
  isConflict: (error: unknown) => boolean;
  /** An error that the same bytes would meet again, e.g. a deck that is too large. */
  isPermanent?: (error: unknown) => boolean;
  retryDelaysMs?: number[];
  /** Store one state of the deck and return the id of the file that holds it. */
  save: (params: {
    bytes: Uint8Array;
    decision?: SlidesProposalDecision;
    expectedFileId: string;
  }) => Promise<string>;
}

/** The open editor, asked for its changes when they are needed ahead of time. */
export interface DeckSource {
  /** Finishes input that is still on its way; `setEditing` tells what it did. */
  flushInput: () => Promise<void>;
  save: () => Promise<Uint8Array>;
}

/**
 * Sends an editing session's changes to the server, one at a time and in
 * order. It lives outside React so that a change made just before the editor
 * closes is still sent.
 */
export class DeckSaver {
  private source?: DeckSource;
  /** The deck has changes whose bytes have not been handed over yet. */
  private editing = false;
  private collecting?: Promise<void>;
  private failures = 0;
  private inFlight?: Promise<void>;
  private readonly listeners = new Set<() => void>();
  private pending?: PendingSave;
  private refused = false;
  private status: DeckSaveStatus = 'saved';
  private timer?: ReturnType<typeof setTimeout>;

  /** The file that holds the last state the server accepted. */
  fileId: string;

  constructor(private readonly options: DeckSaverOptions) {
    this.fileId = options.fileId;
  }

  getStatus = () => this.status;

  /** Whether closing the page now would lose work. */
  hasUnsavedChanges = () => this.status !== 'saved';

  /** Why changes are not stored, once a save failed. */
  getFailure = (): 'retrying' | 'stopped' | undefined => {
    if (this.status === 'conflict') return 'stopped';
    if (this.status === 'error') return this.refused ? 'stopped' : 'retrying';
    return undefined;
  };

  /** The newest state that has not reached the server, to offer as a download. */
  getUnsavedBytes = () => this.pending?.bytes;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  attach = (source: DeckSource) => {
    this.source = source;
  };

  /** The user gave up the unsaved changes, e.g. to load a newer version. */
  abandon = () => {
    clearTimeout(this.timer);
    this.editing = false;
    this.pending = undefined;
    this.source = undefined;
    this.setStatus('saved');
  };

  /** `true` when the deck changed; its bytes follow with `queue`. */
  setEditing = (editing: boolean) => {
    this.editing = editing;
    if (editing && this.status === 'saved') this.setStatus('dirty');
    if (!editing && this.status === 'dirty' && !this.pending) this.setStatus('saved');
  };

  /** Take over changes that have not been handed over yet. */
  collectPending = (): Promise<void> => {
    this.collecting ??= this.collect().finally(() => {
      this.collecting = undefined;
    });
    return this.collecting;
  };

  private collect = async (): Promise<void> => {
    const { source } = this;
    if (!source || this.status === 'conflict') return;
    try {
      await source.flushInput();
      if (!this.editing) return;
      this.editing = false;
      this.queue(await source.save());
    } catch (error) {
      console.error('[slides] the last changes could not be read:', error);
    }
  };

  /** Resolves once everything the user did is stored, or storing it failed. */
  settle = async (): Promise<void> => {
    await this.collectPending();
    return this.flush();
  };

  /**
   * Replace the waiting state with a newer one. `accepted` names proposals the
   * bytes contain: they are only recorded together with those bytes.
   */
  queue = (bytes: Uint8Array, accepted: string[] = []) => {
    this.pending = { accepted: [...(this.pending?.accepted ?? []), ...accepted], bytes };
    if (this.status === 'conflict') return;
    if (this.status === 'saved') this.setStatus('dirty');
    this.schedule(this.options.delayMs ?? 1200);
  };

  /** Send what is waiting now. Resolves once nothing is waiting or a save failed. */
  flush = async (): Promise<void> => {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.inFlight) await this.inFlight;
    if (!this.pending || this.inFlight || this.status === 'conflict') return this.inFlight;
    this.inFlight = this.drain().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  };

  private drain = async () => {
    while (this.pending) {
      const current: PendingSave = this.pending;
      this.setStatus('saving');
      try {
        this.fileId = await this.options.save({
          bytes: current.bytes,
          decision: current.accepted.length > 0 ? { accepted: current.accepted } : undefined,
          expectedFileId: this.fileId,
        });
      } catch (error) {
        if (this.options.isConflict(error)) {
          this.setStatus('conflict');
          return;
        }
        console.error('[slides] save failed:', error);
        this.refused = !!this.options.isPermanent?.(error);
        this.setStatus('error');
        // Only another change, or the user, can help here.
        if (this.refused) return;
        const delays = this.options.retryDelaysMs ?? [3000, 10_000, 30_000];
        const delay = delays[Math.min(this.failures, delays.length - 1)];
        this.failures += 1;
        this.schedule(delay);
        return;
      }
      this.failures = 0;
      this.refused = false;
      if (this.pending === current) {
        this.pending = undefined;
      } else {
        // Changed again meanwhile; what was just recorded must not be sent twice.
        const recorded = new Set(current.accepted);
        this.pending = {
          accepted: this.pending.accepted.filter((id) => !recorded.has(id)),
          bytes: this.pending.bytes,
        };
      }
    }
    this.setStatus(this.editing ? 'dirty' : 'saved');
  };

  private schedule = (delay: number) => {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  };

  private setStatus = (status: DeckSaveStatus) => {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.listeners) listener();
  };
}
