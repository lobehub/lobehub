// The stream viewer's engine, outside React: takes the MessagePort to the stream host from the
// preload, decodes access units with WebCodecs (hardware, no buffering) onto a canvas, plays sound,
// and sends pointer, keyboard, button and clipboard requests back. React reads its snapshot.
import {
  type ControlMessage,
  type DeviceBody,
  type FileTransferFailure,
  type FileTransferUpdate,
  type HostToViewerMessage,
  STREAM_VIEWER_PORT_CHANNEL,
  STREAM_VIEWER_PORT_REQUEST,
  type StreamLink,
  type StreamPeerIdentity,
  type StreamQuality,
  type StreamWindowEntry,
  type ViewerInput,
  type ViewerToHostMessage,
} from '@lobechat/electron-client-ipc/streaming';

import { AudioPlayer, type AudioSummary } from './audioPlayer';
import type { ClipboardSyncPreference } from './clipboardSyncPreference';
import { HingeControl } from './hingeControl';
import {
  createKeyMapper,
  DEFAULT_MODIFIER_MODE,
  type KeyboardKind,
  type KeyMapper,
  keyRoute,
  type ModifierMode,
  publisherKeyboard,
} from './keyMapping';
import { readLocalClipboard, writeLocalClipboard } from './localClipboard';
import type { ModifierModePreference } from './modifierModePreference';
import { attachPointerInput, type PointLocator } from './pointerInput';
import { compactQuality, type QualityPreference } from './qualityPreference';
import type { RemoteCursor } from './remoteCursor';
import { TapProbe } from './tapProbe';
import {
  connectionFromPeerState,
  endsStreaming,
  fromSourceValue,
  isAndroidValue,
  isCapabilityWarning,
  isDesktopValue,
  pickInitialSource,
  type SourcesMessage,
  type StreamEndReason,
  type StreamErrorCode,
  toEndReason,
  toErrorCode,
  toSourceValue,
  type ViewerConnection,
} from './viewerState';

const MAX_DECODE_QUEUE = 2;
/**
 * How long a keyframe request may go unanswered while deltas keep arriving before it is sent again.
 * Longer than the stream host's own request spacing (250 ms), which drops a request that comes too
 * soon after the previous one.
 */
const KEYFRAME_RETRY_MS = 500;
/** Main profile, level 5.1: covers a Simulator screen at 60 fps. */
const HEVC_PROBE_CODEC = 'hvc1.1.6.L153.B0';
const TICK_MS = 1000;
/** How often files dragged over the picture ask the Mac what is under them. */
const DROP_HOVER_MS = 100;

type PublisherStats = NonNullable<Extract<HostToViewerMessage, { type: 'stats' }>['publisher']>;

export type UnlockOutcome = Extract<ControlMessage, { type: 'unlock-result' }>['outcome'] | 'ended';

export interface ViewerStats {
  audio?: AudioSummary;
  codec?: string;
  decodeMs: number;
  encoder?: { bitrate: number; link?: StreamLink };
  fps: number;
  /** The last internal failure (decoder, host), for the debug panel. */
  hostError?: string;
  hostToViewerMs: number;
  probe: string;
  publisher?: PublisherStats;
  received?: number;
  receivedBps?: number;
  resolution?: { height: number; width: number };
  rttMs?: number;
}

export type FileTransfer = { id: number; name: string } & (
  | { state: 'queued' }
  | { placedIn?: string; savedAs: string; state: 'done' }
  | { message?: string; reason: FileTransferFailure; state: 'failed' }
  | { sent: number; size: number; state: 'sending' }
);

export interface DropTarget {
  app?: string;
  /** False when files let go there would only be saved to Downloads. */
  droppable: boolean;
  rect?: { height: number; width: number; x: number; y: number };
}

export const isFileSettled = ({ state }: FileTransfer) => state === 'done' || state === 'failed';

export interface ViewerSnapshot {
  // The hardware of the Simulator `udid`, which may not be the one streaming any more.
  body?: { body: DeviceBody; udid: string };
  /** A Simulator the publisher is booting for this viewer, or failed to. */
  boot?: { state: 'booting' | 'failed'; udid: string };
  clipboardBusy?: 'fetch' | 'send';
  /** The clipboard sync switch; undefined where this viewer does not offer it. */
  clipboardSync?: boolean;
  /**
   * The person at the Mac compares six digits with this screen (`identity.pairingCode`) before
   * allowing this device from now on, or trusting it again.
   */
  comparingCode: boolean;
  connection: ViewerConnection;
  /** The person at the Mac is being asked to allow the desktop. */
  consentPending: boolean;
  cursor?: RemoteCursor;
  /**
   * Where files being dragged over the picture would land, as the Mac last answered: the window
   * there (`rect`, 0..1 of the picture) or the desktop. Undefined while it has not answered (a Mac
   * that cannot drop never does) or once the files left the picture.
   */
  dropTarget?: DropTarget;
  /** The code the session ended with as it came, shown under the words for agents and support. */
  endCode?: string;
  endReason?: StreamEndReason;
  /** The publisher's last error about the chosen source; cleared when a source is streamed. */
  error?: { code: StreamErrorCode; message: string };
  files: FileTransfer[];
  /** At least one frame of the current source was drawn. */
  hasPicture: boolean;
  /** What the streamed Mac's device identity showed; undefined until its offer was checked. */
  identity?: StreamPeerIdentity;
  /** What ⌘ sends to a PC, or Ctrl to a Mac (see keyMapping). */
  modifierMode: ModifierMode;
  /** The limits chosen for the picture; undefined where this viewer does not offer them. */
  quality?: StreamQuality;
  screenLocked: boolean;
  /** The picker value: what the user (or the first listing) chose. */
  selected?: string;
  sound: boolean;
  sources?: SourcesMessage;
  stats: ViewerStats;
  /** What the publisher actually streams; input follows this, not the picker. */
  streaming?: string;
  /** Latest title sample, which can arrive before the source is confirmed. */
  streamWindow?: StreamWindowEntry;
  unlocking: boolean;
  /** Opening, waiting on the other end: `remote_control_asking` while a PC asks its user. */
  waiting?: string;
  /** The streamed desktop's windows, as last listed. */
  windows?: StreamWindowEntry[];
}

export type ClipboardNotice =
  | 'empty'
  | 'failed'
  | 'fetchedImage'
  | 'fetchedText'
  | 'localEmpty'
  | 'readFailed'
  | 'sent'
  | 'syncFailed'
  | 'syncOutdated'
  | 'syncTooLarge'
  | 'writeFailed';

const SYNC_NOTICE = {
  'failed': 'syncFailed',
  'outdated': 'syncOutdated',
  'too-large': 'syncTooLarge',
} as const satisfies Record<string, ClipboardNotice>;

export interface ViewerClientOptions {
  /** Offers clipboard sync and keeps its switch; it needs a viewer on a Mac. */
  clipboardSync?: ClipboardSyncPreference;
  /**
   * The keyboard this viewer has; with the publisher's platform it decides how keys are mapped
   * (see keyMapping). Absent: a Mac's.
   */
  keyboard?: KeyboardKind;
  /** Keeps what ⌘ sends to a PC (Ctrl to a Mac); without it the default lasts the window. */
  modifierMode?: ModifierModePreference;
  /** Transient outcomes the page shows as a toast; `detail` is the system's own message. */
  onClipboardNotice: (notice: ClipboardNotice, detail?: string) => void;
  /** The pixel size of each source the publisher starts streaming, so the window can fit it. */
  onSourceSize?: (size: { height: number; width: number }) => void;
  preferredUdid?: string;
  probe: boolean;
  /** Offers the picture limits and keeps them. */
  quality?: QualityPreference;
  /** Leaves the desktop out of what is opened first, for hosts that do not offer it. */
  simulatorsOnly?: boolean;
  viewerName: string;
}

export class ViewerClient {
  readonly hinge = new HingeControl((angle) => this.send({ angle, type: 'hinge' }));
  readonly keyboard: KeyboardKind;
  /** The mapping keys go through, for the route and mode it was made for. */
  private keyMapper?: { id: string; mapper: KeyMapper };
  private snapshot: ViewerSnapshot = {
    comparingCode: false,
    connection: 'connecting',
    consentPending: false,
    files: [],
    hasPicture: false,
    modifierMode: DEFAULT_MODIFIER_MODE,
    screenLocked: false,
    sound: false,
    stats: { decodeMs: 0, fps: 0, hostToViewerMs: 0, probe: '' },
    unlocking: false,
  };
  /** Whether the host was last told that the viewer is in the stream with clipboard sync on. */
  private clipboardSyncActive = false;
  private focused = false;
  private nextFileId = 1;
  private nextFileBatch = 1;
  private dropHoverAt?: { x: number; y: number };
  private dropHoverSent?: { x: number; y: number };
  private dropHoverTimer?: ReturnType<typeof setTimeout>;
  private readonly cursorImages = new Map<string, string>();
  private pendingUnlock?: Promise<UnlockOutcome>;
  private settleUnlock?: (outcome: UnlockOutcome) => void;
  private readonly listeners = new Set<() => void>();
  private readonly pictureListeners = new Set<() => void>();
  private pointLocator?: PointLocator;

  private port?: MessagePort;
  private canvas?: HTMLCanvasElement;
  private context?: CanvasRenderingContext2D;
  private input?: ReturnType<typeof attachPointerInput>;
  private decoder?: VideoDecoder;
  private configuredCodec?: string;
  private waitingForKeyframe = true;
  private lastKeyframeRequestMs = -Infinity;
  private chunkTimestamp = 0;
  private readonly decodeStartedAt = new Map<number, number>();
  private framesThisSecond = 0;
  private bytesThisSecond = 0;
  private sourceSize?: { height: number; width: number };
  private resolution?: { height: number; width: number };
  private encoder?: { bitrate: number; link?: StreamLink };
  private decodeMs = 0;
  private hostToViewerMs = 0;
  private hostStats?: Extract<HostToViewerMessage, { type: 'stats' }>;
  private hostError?: string;
  private readonly audio = new AudioPlayer((message) => (this.hostError = message));
  private readonly probe?: TapProbe;
  private timer?: ReturnType<typeof setInterval>;

  /** Only standalone viewers own a native window. */
  readonly fitWindow?: () => void;

  constructor(private readonly options: ViewerClientOptions) {
    const { onSourceSize } = options;
    if (onSourceSize) {
      this.fitWindow = () => {
        if (this.sourceSize && this.snapshot.streaming && this.snapshot.connection !== 'ended')
          onSourceSize(this.sourceSize);
      };
    }
    this.keyboard = options.keyboard ?? 'mac';
    this.snapshot.clipboardSync = options.clipboardSync?.read();
    this.snapshot.modifierMode = options.modifierMode?.read() ?? DEFAULT_MODIFIER_MODE;
    this.snapshot.quality = options.quality?.read();
    if (options.probe) {
      this.probe = new TapProbe(
        (input) => this.sendInput(input),
        (samples) => this.send({ samples, type: 'probe-result' }),
      );
    }
  }

  // ── React binding ──────────────────────────────────────────────────────────────────────────

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  onPicture(listener: () => void) {
    this.pictureListeners.add(listener);
    return () => {
      this.pictureListeners.delete(listener);
    };
  }

  setPointLocator(locator: PointLocator | undefined) {
    this.pointLocator = locator;
  }

  /** Asks the preload for the port to the stream host; the window's one session starts with it. */
  connect() {
    if (this.timer) return;
    window.addEventListener('message', this.onWindowMessage);
    window.addEventListener('focus', this.onFocusChange);
    window.addEventListener('blur', this.onFocusChange);
    this.focused = document.hasFocus();
    window.postMessage(STREAM_VIEWER_PORT_REQUEST, '*');
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Ends this viewer's side: no more messages either way, and the port is closed. */
  dispose() {
    window.removeEventListener('message', this.onWindowMessage);
    window.removeEventListener('focus', this.onFocusChange);
    window.removeEventListener('blur', this.onFocusChange);
    clearInterval(this.timer);
    clearTimeout(this.dropHoverTimer);
    this.timer = undefined;
    this.port?.close();
    this.port = undefined;
    this.hinge.reset();
    this.end('viewer_closed');
  }

  /** Window height outside the picture: the toolbar and anything else around the stage. */
  chromeHeight() {
    return this.canvas ? Math.max(0, window.innerHeight - this.canvas.clientHeight) : 0;
  }

  attachCanvas(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d') ?? undefined;
    this.input = attachPointerInput(canvas, {
      isDisplay: () => isDesktopValue(this.snapshot.streaming),
      locate: () => this.pointLocator,
      scrollsWithWheel: () => isAndroidValue(this.snapshot.streaming),
      sendInput: (input, capsLock) => this.sendInput(input, capsLock),
    });
    return () => {
      this.input?.detach();
      this.input = undefined;
      if (this.canvas === canvas) {
        this.canvas = undefined;
        this.context = undefined;
      }
    };
  }

  // ── Commands from the page ─────────────────────────────────────────────────────────────────

  selectSource(value: string) {
    if (value !== this.snapshot.selected) this.reopenSource(value);
  }

  /** Asks for `value` even when it is already chosen, e.g. after a permission was given. */
  reopenSource(value: string) {
    this.input?.reset();
    this.set({ boot: undefined, error: undefined, selected: value });
    this.send({ source: fromSourceValue(value), type: 'select' });
  }

  listWindows() {
    this.send({ type: 'list-windows' });
  }

  setSound(enabled: boolean) {
    this.send({ enabled, type: 'audio' });
  }

  /** Changes the limits in `patch`; one set to undefined is automatic again. */
  setQuality(patch: StreamQuality) {
    const quality = compactQuality({ ...this.snapshot.quality, ...patch });
    this.options.quality?.write(quality);
    this.set({ quality });
    this.send({ ...quality, type: 'quality' });
  }

  /** Presses and releases a hardware button of the streamed Simulator or phone. */
  pressButton(name: Extract<ViewerInput, { t: 'button' }>['name']) {
    this.sendInput({ name, phase: 'down', t: 'button' });
    this.sendInput({ name, phase: 'up', t: 'button' });
  }

  async sendClipboard() {
    let local;
    try {
      local = await readLocalClipboard();
    } catch (error) {
      this.options.onClipboardNotice('readFailed', (error as Error).message);
      return;
    }
    if (!local) {
      this.options.onClipboardNotice('localEmpty');
      return;
    }
    this.set({ clipboardBusy: 'send' });
    this.send({ data: local.data, mime: local.mime, type: 'clipboard-send' });
  }

  fetchClipboard() {
    this.set({ clipboardBusy: 'fetch' });
    this.send({ type: 'clipboard-fetch' });
  }

  setClipboardSync(enabled: boolean) {
    this.options.clipboardSync?.write(enabled);
    this.set({ clipboardSync: enabled });
  }

  /** What ⌘ sends to a PC (Ctrl to a Mac); a key the old mapping holds down is let go first. */
  setModifierMode(modifierMode: ModifierMode) {
    this.options.modifierMode?.write(modifierMode);
    this.set({ modifierMode });
    this.currentKeyMapper();
  }

  private onFocusChange = (event: FocusEvent) => {
    this.focused = event.type === 'focus';
    this.updateClipboardSync();
  };

  /**
   * Clipboards are synced only while the user is in the streamed desktop, so nothing copied there
   * in the meantime replaces what they copy elsewhere on this device.
   */
  private updateClipboardSync() {
    const { clipboardSync, connection, streaming } = this.snapshot;
    const active =
      !!clipboardSync && this.focused && connection === 'connected' && isDesktopValue(streaming);
    if (active === this.clipboardSyncActive) return;
    this.clipboardSyncActive = active;
    this.send({ active, type: 'clipboard-sync' });
  }

  /**
   * `path` is null for something dropped that is no file on this device, e.g. a web page's image.
   * With `at` (0..1 of the picture, where they were let go) the Mac also drops them, together, into
   * whatever is there once they arrived.
   */
  sendFiles(files: { name: string; path: string | null }[], at?: { x: number; y: number }) {
    if (this.snapshot.connection === 'ended') return;
    const batch = at && files.some(({ path }) => path) ? this.nextFileBatch++ : undefined;
    const added = files.map(({ name, path }): FileTransfer => {
      const id = this.nextFileId++;
      if (!path) return { id, name, reason: 'unreadable', state: 'failed' };
      this.send(
        batch === undefined
          ? { id, path, type: 'file-send' }
          : { batch, id, path, type: 'file-send' },
      );
      return { id, name, state: 'queued' };
    });
    if (batch !== undefined && at) this.send({ batch, type: 'file-place', x: at.x, y: at.y });
    this.set({ files: [...this.snapshot.files, ...added] });
  }

  /**
   * Files are being dragged over this point of the picture (0..1), or undefined once they left it.
   * The Mac is asked what is there at most every DROP_HOVER_MS, always with the latest point.
   */
  hoverDrop(at: { x: number; y: number } | undefined) {
    this.dropHoverAt = at;
    if (!at) {
      clearTimeout(this.dropHoverTimer);
      this.dropHoverTimer = undefined;
      this.dropHoverSent = undefined;
      if (this.snapshot.dropTarget) this.set({ dropTarget: undefined });
      return;
    }
    if (!this.dropHoverTimer) this.flushDropHover();
  }

  private flushDropHover = () => {
    this.dropHoverTimer = undefined;
    const at = this.dropHoverAt;
    if (!at || (at.x === this.dropHoverSent?.x && at.y === this.dropHoverSent?.y)) return;
    this.dropHoverSent = at;
    this.send({ type: 'drop-hover', x: at.x, y: at.y });
    this.dropHoverTimer = setTimeout(this.flushDropHover, DROP_HOVER_MS);
  };

  revealFile(id: number) {
    this.send({ id, type: 'file-reveal' });
  }

  /** Cancels a file still on its way, or takes a settled one off the list. */
  removeFile(id: number) {
    const file = this.snapshot.files.find((item) => item.id === id);
    if (!file) return;
    if (!isFileSettled(file)) this.send({ id, type: 'file-cancel' });
    this.set({ files: this.snapshot.files.filter((item) => item !== file) });
  }

  clearSettledFiles() {
    this.set({ files: this.snapshot.files.filter((file) => !isFileSettled(file)) });
  }

  private onFileUpdate(update: FileTransferUpdate) {
    this.set({
      files: this.snapshot.files.map((file) =>
        file.id === update.id ? { ...update, name: file.name } : file,
      ),
    });
  }

  unlock(password: string): Promise<UnlockOutcome> {
    if (this.pendingUnlock) return this.pendingUnlock;
    const { promise, resolve } = Promise.withResolvers<UnlockOutcome>();
    this.pendingUnlock = promise;
    this.settleUnlock = resolve;
    this.set({ unlocking: true });
    this.send({ password, type: 'unlock' });
    return promise;
  }

  private finishUnlock(outcome: UnlockOutcome) {
    const settle = this.settleUnlock;
    this.pendingUnlock = undefined;
    this.settleUnlock = undefined;
    if (this.snapshot.unlocking) this.set({ unlocking: false });
    settle?.(outcome);
  }

  // ── Host messages ──────────────────────────────────────────────────────────────────────────

  private onWindowMessage = (event: MessageEvent) => {
    if (event.data !== STREAM_VIEWER_PORT_CHANNEL || !event.ports[0]) return;
    window.removeEventListener('message', this.onWindowMessage);
    const port = event.ports[0];
    this.port = port;
    port.onmessage = ({ data }: MessageEvent<HostToViewerMessage>) => this.onHostMessage(data);
    // A host process that dies cannot post `ended`; its end of the port closing is all that is left.
    port.addEventListener('close', () => {
      if (this.port !== port || this.snapshot.connection === 'ended') return;
      this.end(this.snapshot.connection === 'connecting' ? 'host_start_failed' : 'host_exited');
    });
    void this.sendHello();
  };

  private async sendHello() {
    const hevc = await VideoDecoder.isConfigSupported({
      codec: HEVC_PROBE_CODEC,
      hardwareAcceleration: 'prefer-hardware',
    })
      .then((support) => support.supported === true)
      .catch(() => false);
    this.send({
      decoders: { h264: true, hevc },
      type: 'hello',
      viewerName: this.options.viewerName,
      viewport: {
        height: Math.round(screen.height * devicePixelRatio),
        width: Math.round(screen.width * devicePixelRatio),
      },
    });
    const { quality } = this.snapshot;
    if (quality && Object.keys(quality).length > 0) this.send({ ...quality, type: 'quality' });
  }

  private onHostMessage(data: HostToViewerMessage) {
    switch (data.type) {
      case 'access-unit': {
        this.onAccessUnit(data);
        break;
      }
      case 'audio': {
        // The publisher sends sound only while it is switched on.
        this.audio.push(data.data);
        break;
      }
      case 'stats': {
        this.hostStats = data;
        break;
      }
      case 'control': {
        this.onControl(data.message);
        break;
      }
      case 'clipboard': {
        void this.onClipboardResult(data);
        break;
      }
      case 'file': {
        this.onFileUpdate(data.update);
        break;
      }
      case 'connection': {
        const connection = connectionFromPeerState(data.state, this.snapshot.connection);
        this.set({
          connection,
          ...(connection === 'connected' && { waiting: undefined }),
        });
        break;
      }
      case 'waiting': {
        this.set({ waiting: data.reason });
        break;
      }
      case 'identity': {
        this.set({ identity: data.identity });
        break;
      }
      case 'ended': {
        this.end(data.reason);
        break;
      }
      case 'error': {
        this.hostError = data.message;
        break;
      }
    }
  }

  private onControl(message: ControlMessage) {
    switch (message.type) {
      case 'sources': {
        // The control channel is open, so the peer connection is up.
        this.set({
          connection: this.snapshot.connection === 'ended' ? 'ended' : 'connected',
          sources: message,
        });
        if (this.snapshot.selected) return;
        const initial = pickInitialSource(message, this.options);
        if (initial) this.selectSource(initial);
        break;
      }
      case 'window-title': {
        this.set({ streamWindow: message.window });
        break;
      }
      case 'windows': {
        // A fresh picker listing supersedes an earlier sample of the same window.
        const { streamWindow } = this.snapshot;
        this.set({
          streamWindow: message.windows.some(({ id }) => id === streamWindow?.id)
            ? undefined
            : streamWindow,
          windows: message.windows,
        });
        break;
      }
      case 'device-body': {
        this.set({ body: { body: message.body, udid: message.udid } });
        this.followFold();
        break;
      }
      case 'boot-progress': {
        this.set({
          boot:
            message.state === 'booted' ? undefined : { state: message.state, udid: message.udid },
        });
        break;
      }
      case 'selected': {
        const streaming = toSourceValue(message.source);
        const previous = this.snapshot.streaming;
        // The Mac opens a fresh input for every source, also one it falls back to by itself.
        if (streaming !== previous) {
          this.input?.reset();
          this.hinge.reset();
          this.resolution = undefined;
        }
        this.set({
          boot: undefined,
          comparingCode: false,
          consentPending: false,
          // A capability warning came with this source, before its first frame.
          error: isCapabilityWarning(this.snapshot.error?.code) ? this.snapshot.error : undefined,
          hasPicture: streaming === this.snapshot.streaming && this.snapshot.hasPicture,
          streaming,
        });
        // Video and control travel apart: the new source's first keyframe may have decoded before
        // this, and an idle desktop sends no other frame to show the picture by.
        if (streaming !== previous) this.requestKeyframe();
        this.sourceSize = { height: message.height, width: message.width };
        this.fitWindow?.();
        break;
      }
      case 'drop-target': {
        // An answer that arrives after the files left the picture is about nothing shown.
        if (!this.dropHoverAt) break;
        this.set({
          dropTarget: {
            droppable: message.droppable,
            ...(message.app ? { app: message.app } : {}),
            ...(message.rect ? { rect: message.rect } : {}),
          },
        });
        break;
      }
      case 'encoder': {
        this.encoder = { bitrate: message.bitrate, link: message.link };
        break;
      }
      case 'audio': {
        if (!message.enabled) this.audio.stop();
        this.set({ sound: message.enabled });
        break;
      }
      case 'consent': {
        this.set({
          comparingCode: message.state === 'confirm-code',
          consentPending: message.state === 'pending' || message.state === 'confirm-code',
        });
        break;
      }
      case 'cursor': {
        const { id, png, type: _type, ...shape } = message;
        if (png) this.cursorImages.set(id, `data:image/png;base64,${png}`);
        const url = this.cursorImages.get(id);
        if (url) this.set({ cursor: { ...shape, url } });
        break;
      }
      case 'screen-lock': {
        this.set({ screenLocked: message.locked });
        break;
      }
      case 'unlock-result': {
        this.finishUnlock(message.outcome);
        break;
      }
      case 'error': {
        const code = toErrorCode(message.code);
        // A refused desktop leaves the previous source streaming, so the picker goes back to it.
        // Other failures come after the Mac closed it: nothing is chosen, so any source (the
        // failed one too, once fixed) can be picked again.
        this.set({
          boot: code === 'boot_failed' ? undefined : this.snapshot.boot,
          comparingCode: false,
          consentPending: false,
          error: { code, message: message.message },
          ...(code === 'consent_denied' && { selected: this.snapshot.streaming }),
          ...(endsStreaming(code) && {
            hasPicture: false,
            selected: undefined,
            streaming: undefined,
          }),
        });
        break;
      }
    }
  }

  private async onClipboardResult(result: Extract<HostToViewerMessage, { type: 'clipboard' }>) {
    const notify = this.options.onClipboardNotice;
    if (result.action === 'sync-failed') {
      notify(SYNC_NOTICE[result.reason], result.message);
      return;
    }
    this.set({ clipboardBusy: undefined });
    switch (result.action) {
      case 'sent': {
        notify('sent');
        break;
      }
      case 'fetched': {
        if (!result.content) {
          notify('empty');
          break;
        }
        try {
          await writeLocalClipboard(result.content);
          notify(result.content.mime === 'image/png' ? 'fetchedImage' : 'fetchedText');
        } catch (error) {
          notify('writeFailed', (error as Error).message);
        }
        break;
      }
      case 'failed': {
        notify('failed', result.message);
        break;
      }
    }
  }

  private end(reason: string) {
    this.finishUnlock('ended');
    this.decoder?.close();
    this.decoder = undefined;
    this.configuredCodec = undefined;
    this.audio.close();
    this.probe?.close();
    this.set({
      boot: undefined,
      clipboardBusy: undefined,
      comparingCode: false,
      connection: 'ended',
      consentPending: false,
      endCode: reason,
      waiting: undefined,
      endReason: toEndReason(reason),
      files: this.snapshot.files.map((file) =>
        isFileSettled(file)
          ? file
          : { id: file.id, name: file.name, reason: 'ended', state: 'failed' },
      ),
    });
  }

  // ── Decoding ───────────────────────────────────────────────────────────────────────────────

  private requestKeyframe() {
    this.waitingForKeyframe = true;
    this.lastKeyframeRequestMs = performance.now();
    this.send({ type: 'keyframe' });
  }

  private configure(codec: string) {
    if (this.decoder?.state !== 'closed') this.decoder?.close();
    this.decoder = new VideoDecoder({
      error: (error) => {
        this.hostError = `decoder: ${error.message}`;
        this.configuredCodec = undefined;
        this.requestKeyframe();
      },
      output: (frame) => this.onFrame(frame),
    });
    this.decoder.configure({
      codec,
      hardwareAcceleration: 'prefer-hardware',
      optimizeForLatency: true,
    });
    this.configuredCodec = codec;
    this.waitingForKeyframe = true;
  }

  private onAccessUnit(unit: Extract<HostToViewerMessage, { type: 'access-unit' }>) {
    if (this.snapshot.connection === 'ended') return;
    this.hostToViewerMs = Date.now() - unit.receivedWallMs;
    this.bytesThisSecond += unit.data.byteLength;
    if (
      unit.key &&
      unit.codecString &&
      (unit.paramSetsChanged || unit.codecString !== this.configuredCodec)
    )
      this.configure(unit.codecString);
    const decoder = this.decoder;
    if (decoder?.state !== 'configured') {
      if (!unit.key) this.requestKeyframe();
      return;
    }
    if (this.waitingForKeyframe && !unit.key) {
      // A request can be lost on the way, and nothing else would ask again: the picture would stay
      // frozen while deltas keep arriving.
      if (performance.now() - this.lastKeyframeRequestMs >= KEYFRAME_RETRY_MS)
        this.requestKeyframe();
      return;
    }
    // A decoder that falls behind would show a picture drifting into the past; skip to a keyframe.
    if (!unit.key && decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      this.requestKeyframe();
      return;
    }
    this.waitingForKeyframe = false;
    this.chunkTimestamp++;
    this.decodeStartedAt.set(this.chunkTimestamp, performance.now());
    decoder.decode(
      new EncodedVideoChunk({
        data: unit.data,
        timestamp: this.chunkTimestamp,
        type: unit.key ? 'key' : 'delta',
      }),
    );
  }

  private onFrame(frame: VideoFrame) {
    const startedAt = this.decodeStartedAt.get(frame.timestamp);
    this.decodeStartedAt.delete(frame.timestamp);
    if (startedAt !== undefined) this.decodeMs = performance.now() - startedAt;
    const canvas = this.canvas;
    if (canvas && this.context) {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      this.context.drawImage(frame, 0, 0);
      for (const listener of this.pictureListeners) listener();
    }
    if (
      this.resolution?.width !== frame.displayWidth ||
      this.resolution.height !== frame.displayHeight
    ) {
      this.resolution = { height: frame.displayHeight, width: frame.displayWidth };
      // Rotation can change the decoded picture without another source selection.
      if (
        this.sourceSize?.width !== frame.displayWidth ||
        this.sourceSize.height !== frame.displayHeight
      ) {
        this.sourceSize = this.resolution;
        this.fitWindow?.();
      }
      this.followFold();
    }
    this.probe?.onFrame(frame);
    frame.close();
    this.framesThisSecond++;
    if (!this.snapshot.hasPicture) this.set({ hasPicture: true });
  }

  /** A foldable's inner display is the one that is wider than tall. */
  private followFold() {
    const { body, streaming } = this.snapshot;
    if (this.resolution && body?.body.fold && body.udid === streaming)
      this.hinge.showing(this.resolution.width > this.resolution.height);
  }

  // ── Plumbing ───────────────────────────────────────────────────────────────────────────────

  private tick() {
    // Until the first keyframe decodes, keep asking: the first request can race the connection.
    if (
      this.port &&
      this.snapshot.selected &&
      this.snapshot.connection !== 'ended' &&
      this.decoder?.state !== 'configured'
    )
      this.requestKeyframe();
    const fps = this.framesThisSecond;
    this.framesThisSecond = 0;
    const receivedBps = (this.bytesThisSecond * 8 * 1000) / TICK_MS;
    this.bytesThisSecond = 0;
    this.set({
      stats: {
        audio: this.snapshot.sound ? this.audio.tick() : undefined,
        codec: this.configuredCodec,
        decodeMs: this.decodeMs,
        encoder: this.encoder,
        fps,
        hostError: this.hostError,
        hostToViewerMs: this.hostToViewerMs,
        probe: this.probe?.summary ?? '',
        publisher: this.hostStats?.publisher,
        received: this.hostStats?.received,
        receivedBps,
        resolution: this.resolution,
        rttMs: this.hostStats?.rttMs,
      },
    });
  }

  private send(message: ViewerToHostMessage) {
    this.port?.postMessage(message);
  }

  /**
   * The mapping for this viewer's keyboard, the publisher's platform and the chosen mode, made anew
   * when one of them changed; what the old one held down there is let go first.
   */
  private currentKeyMapper() {
    const route = keyRoute(this.keyboard, publisherKeyboard(this.snapshot.sources?.platform));
    const id = `${route}:${this.snapshot.modifierMode}`;
    if (this.keyMapper?.id === id) return this.keyMapper.mapper;
    for (const input of this.keyMapper?.mapper.release() ?? []) this.send({ input, type: 'input' });
    const mapper = createKeyMapper(route, this.snapshot.modifierMode);
    this.keyMapper = { id, mapper };
    return mapper;
  }

  /** `capsLock`: the lock's state, from a key event that says it. */
  private sendInput(input: ViewerInput, capsLock?: boolean) {
    if (this.snapshot.connection === 'ended') return;
    if (input.t === 'key') {
      const keys = this.currentKeyMapper().map({ capsLock, code: input.code, phase: input.phase });
      for (const key of keys) this.send({ input: key, type: 'input' });
      return;
    }
    this.send({ input, type: 'input' });
  }

  private set(patch: Partial<ViewerSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.updateClipboardSync();
    for (const listener of this.listeners) listener();
  }
}
