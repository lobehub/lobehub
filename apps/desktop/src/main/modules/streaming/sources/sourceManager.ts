import type { ControlMessage, StreamSource } from '@lobechat/electron-client-ipc/streaming';

import type { SimulatorEntry } from './simulators';

/** A failure to open a source that the viewer should tell apart, e.g. a missing permission. */
export class SourceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A source being captured; closing it stops capture, encoding and input for it. */
export interface ActiveSource {
  close: () => void;
}

export interface SourceManagerDeps {
  /** Whether the viewer may see `source`; the desktop asks the person at the Mac. */
  authorize: (source: StreamSource) => Promise<boolean>;
  /** Boots the Simulator and resolves once it is ready; rejects on failure or when `signal` aborts. */
  boot: (udid: string, signal: AbortSignal) => Promise<void>;
  /** Whether the main display can be streamed, and why not. */
  display: () => { available: boolean; reason?: string };
  listSimulators: () => Promise<SimulatorEntry[]>;
  /** Starts capturing `source` (`simulator` is its list entry); throws when it cannot. */
  open: (source: StreamSource, simulator?: SimulatorEntry) => ActiveSource;
  sendControl: (message: ControlMessage) => void;
}

/**
 * The publisher's sources: lists them for the viewer and switches between them mid-session. A
 * Simulator that is not running is booted first, with progress on the control channel. A newer
 * selection supersedes an older one still booting or awaiting consent, which is then abandoned
 * unopened. The current source keeps streaming until the new one is allowed, so a refusal leaves
 * the viewer where it was.
 */
export class SourceManager {
  private active?: ActiveSource;
  private booting?: AbortController;
  private generation = 0;

  constructor(private readonly deps: SourceManagerDeps) {}

  async sendSources() {
    try {
      const simulators = await this.deps.listSimulators();
      this.deps.sendControl({ display: this.deps.display(), simulators, type: 'sources' });
    } catch (error) {
      this.deps.sendControl({
        display: this.deps.display(),
        simulators: [],
        simulatorsUnavailableReason: (error as Error).message,
        type: 'sources',
      });
    }
  }

  async select(source: StreamSource) {
    const generation = ++this.generation;
    this.abortBoot();
    const allowed = await this.deps.authorize(source).catch(() => false);
    if (generation !== this.generation) return;
    if (!allowed) {
      this.sendError('consent_denied', 'The person at the streamed Mac did not allow this.');
      return;
    }
    this.closeActive();

    let entry: SimulatorEntry | undefined;
    if (source.kind === 'simulator') {
      entry = (await this.deps.listSimulators().catch(() => [])).find(
        (simulator) => simulator.udid === source.udid,
      );
      if (generation !== this.generation) return;
      if (!entry) {
        this.sendError('source_unavailable', `Simulator ${source.udid} is not on this Mac.`);
        return;
      }
      if (entry.state !== 'booted' && !(await this.boot(source.udid, generation))) return;
    }

    try {
      this.active = this.deps.open(source, entry);
    } catch (error) {
      const code = error instanceof SourceError ? error.code : 'source_unavailable';
      this.sendError(code, (error as Error).message);
    }
  }

  /** Closes `source` if it is still the open one, leaving any selection in flight alone. */
  release(source: ActiveSource) {
    if (this.active === source) this.closeActive();
  }

  /** Ends whatever is current: the open source and any selection in flight. */
  close() {
    this.generation++;
    this.abortBoot();
    this.closeActive();
  }

  private abortBoot() {
    this.booting?.abort();
    this.booting = undefined;
  }

  private closeActive() {
    this.active?.close();
    this.active = undefined;
  }

  /** Boots for the selection `generation`; true when it is booted and still the current one. */
  private async boot(udid: string, generation: number) {
    const controller = new AbortController();
    this.booting = controller;
    this.deps.sendControl({ state: 'booting', type: 'boot-progress', udid });
    try {
      await this.deps.boot(udid, controller.signal);
    } catch (error) {
      if (generation !== this.generation) return false;
      this.booting = undefined;
      this.deps.sendControl({ state: 'failed', type: 'boot-progress', udid });
      this.sendError('boot_failed', (error as Error).message);
      return false;
    }
    if (generation !== this.generation) return false;
    this.booting = undefined;
    this.deps.sendControl({ state: 'booted', type: 'boot-progress', udid });
    // The viewer's list still shows it shut down.
    await this.sendSources();
    return generation === this.generation;
  }

  private sendError(code: string, message: string) {
    this.deps.sendControl({ code, message, type: 'error' });
  }
}
