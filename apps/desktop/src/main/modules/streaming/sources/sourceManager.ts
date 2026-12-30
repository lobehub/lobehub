import type {
  ControlMessage,
  StreamAndroidEntry,
  StreamSource,
} from '@lobechat/electron-client-ipc/streaming';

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
  /** Phones on adb; rejects with the reason when there is no adb to ask. */
  listAndroid?: () => Promise<StreamAndroidEntry[]>;
  listSimulators: () => Promise<SimulatorEntry[]>;
  /**
   * Starts capturing `source` (`simulator` is its list entry); throws when it cannot. A phone opens
   * asynchronously (the helper is pushed and started over adb). `signal` aborts when a newer
   * selection supersedes this one: an async open must then close what it opened and reject without
   * making it current, so it never takes over input or the stream from the newer source.
   */
  open: (
    source: StreamSource,
    simulator: SimulatorEntry | undefined,
    signal: AbortSignal,
  ) => ActiveSource | Promise<ActiveSource>;
  /** `process.platform` of this publisher, told to the viewer with the sources. */
  platform?: string;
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
  /** Aborts when the selection in flight is superseded or the manager closes. */
  private selection?: AbortController;
  /** The phone list last sent, to resend only when it changes. */
  private sentPhones?: string;
  private phoneWatch?: ReturnType<typeof setInterval>;
  private phoneCheckRunning = false;

  constructor(private readonly deps: SourceManagerDeps) {}

  private listPhones() {
    return this.deps.listAndroid
      ? this.deps.listAndroid().then(
          (list) => ({ list }),
          (error: Error) => ({ list: [] as StreamAndroidEntry[], reason: error.message }),
        )
      : Promise.resolve(undefined);
  }

  /**
   * Keeps the viewer's phone list current: a phone plugged in, unplugged, or newly allowing USB
   * debugging is sent within `intervalMs`. Only a change is sent; stops with {@link close}.
   */
  watchPhones(intervalMs = 2000) {
    if (!this.deps.listAndroid || this.phoneWatch) return;
    this.phoneWatch = setInterval(() => void this.checkPhones(), intervalMs);
  }

  private async checkPhones() {
    if (this.phoneCheckRunning) return;
    this.phoneCheckRunning = true;
    try {
      const phones = await this.listPhones();
      if (this.phoneWatch && JSON.stringify(phones) !== this.sentPhones) await this.sendSources();
    } finally {
      this.phoneCheckRunning = false;
    }
  }

  async sendSources() {
    const [simulators, android] = await Promise.all([
      this.deps.listSimulators().then(
        (list) => ({ list }),
        (error: Error) => ({ list: [], reason: error.message }),
      ),
      this.listPhones(),
    ]);
    this.sentPhones = JSON.stringify(android);
    this.deps.sendControl({
      display: this.deps.display(),
      quality: true,
      scale: true,
      simulators: simulators.list,
      ...('reason' in simulators && { simulatorsUnavailableReason: simulators.reason }),
      ...(android && { android: android.list }),
      ...(android && 'reason' in android && { androidUnavailableReason: android.reason }),
      ...(this.deps.platform && { platform: this.deps.platform }),
      type: 'sources',
    });
  }

  async select(source: StreamSource) {
    const generation = ++this.generation;
    this.abortBoot();
    this.selection?.abort();
    const selection = new AbortController();
    this.selection = selection;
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

    if (source.kind === 'android' && !(await this.checkPhone(source.serial, generation))) return;

    try {
      const opened = await this.deps.open(source, entry, selection.signal);
      // A newer selection came in while the phone was starting: this one is no longer wanted. An
      // `open` that honours the signal never gets here; this guards one that does not.
      if (generation !== this.generation) {
        opened.close();
        return;
      }
      this.active = opened;
    } catch (error) {
      if (generation !== this.generation) return;
      const code = error instanceof SourceError ? error.code : 'source_unavailable';
      this.sendError(code, (error as Error).message);
    }
  }

  /** Whether the phone is still on adb and allowed this computer, telling the viewer when not. */
  private async checkPhone(serial: string, generation: number) {
    let phones: StreamAndroidEntry[];
    try {
      phones = (await this.deps.listAndroid?.()) ?? [];
    } catch (error) {
      if (generation === this.generation) {
        const code = error instanceof SourceError ? error.code : 'source_unavailable';
        this.sendError(code, (error as Error).message);
      }
      return false;
    }
    if (generation !== this.generation) return false;
    const phone = phones.find((entry) => entry.serial === serial);
    if (phone?.state === 'device') return true;
    this.sendError(
      'source_unavailable',
      phone?.state === 'unauthorized'
        ? 'Allow USB debugging for this computer on the phone, then choose it again.'
        : `The phone ${serial} is not connected.`,
    );
    return false;
  }

  /** Closes `source` if it is still the open one, leaving any selection in flight alone. */
  release(source: ActiveSource) {
    if (this.active === source) this.closeActive();
  }

  /** Ends whatever is current: the open source and any selection in flight. */
  close() {
    clearInterval(this.phoneWatch);
    this.phoneWatch = undefined;
    this.generation++;
    this.abortBoot();
    this.selection?.abort();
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
