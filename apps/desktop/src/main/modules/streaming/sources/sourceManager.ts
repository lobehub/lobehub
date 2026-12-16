import type { ControlMessage, StreamSource } from '~common/streaming/protocol';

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
  /** Boots the Simulator and resolves once it is ready; rejects on failure or when `signal` aborts. */
  boot: (udid: string, signal: AbortSignal) => Promise<void>;
  /** Whether the main display can be streamed, and why not. */
  display: () => { available: boolean; reason?: string };
  listSimulators: () => Promise<SimulatorEntry[]>;
  /** Starts capturing `source`; throws when it cannot. */
  open: (source: StreamSource) => ActiveSource;
  sendControl: (message: ControlMessage) => void;
}

/**
 * The publisher's sources: lists them for the viewer and switches between them mid-session. A
 * Simulator that is not running is booted first, with progress on the control channel. A newer
 * selection supersedes an older one still booting, which is then abandoned unopened.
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
    const generation = this.supersede();
    if (source.kind === 'simulator') {
      const entry = (await this.deps.listSimulators().catch(() => [])).find(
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
      this.active = this.deps.open(source);
    } catch (error) {
      const code = error instanceof SourceError ? error.code : 'source_unavailable';
      this.sendError(code, (error as Error).message);
    }
  }

  close() {
    this.supersede();
  }

  /** Ends whatever is current: the open source and any boot in flight. */
  private supersede() {
    this.generation++;
    this.booting?.abort();
    this.booting = undefined;
    this.active?.close();
    this.active = undefined;
    return this.generation;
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
