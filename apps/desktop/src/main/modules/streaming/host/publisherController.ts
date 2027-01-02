import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import type { StreamRelayQuota } from '@lobechat/device-gateway-client';
import type {
  ControlMessage,
  InputMessage,
  StreamLink,
  StreamQuality,
  StreamSource,
} from '@lobechat/electron-client-ipc/streaming';
import type {
  DisplayPermissions,
  EncodedAudioPacket,
  EncodedVideoFrame,
  ProcessAudio,
  VideoStream,
  VideoStreamEvent,
} from '@lobechat/electron-mac-stream';

import {
  androidClipboard,
  macClipboard,
  macSyncPasteboard,
  simulatorClipboard,
} from '../clipboard/backends';
import { ClipboardServer } from '../clipboard/endpoints';
import { PublisherClipboardSync } from '../clipboard/sync';
import { AimdController } from '../congestion/aimd';
import { dropTargetFor, pointInFrame } from '../files/placement';
import { type DropOutcome, FileReceiver } from '../files/receiver';
import { adbFor, findAdb, listAndroidDevices } from '../sources/android/adb';
import { type AndroidInput, openAndroidStream } from '../sources/android/androidStream';
import { ensureScrcpyServer } from '../sources/android/scrcpyServer';
import { readDeviceBody } from '../sources/deviceBody';
import {
  atDensity,
  captureViewport,
  fitDisplaySize,
  openPrivacySettings,
} from '../sources/display';
import {
  bootSimulator,
  findSimulatorRootPid,
  listSimulators,
  type SimulatorEntry,
} from '../sources/simulators';
import { type ActiveSource, SourceError, SourceManager } from '../sources/sourceManager';
import { fitWindowSize, toWindowEntries, toWindowEntry, watchWindow } from '../sources/windows';
import type { IceServerInput } from '../transport/iceServers';
import { PublisherSession } from '../transport/publisherSession';
import type { SignalingChannel } from '../transport/signaling';
import { applyAndroidInput } from './androidInputBridge';
import { bitrateProfile, limitBitrate, pacingFor, relayedCeiling } from './bitrate';
import { CursorWatch } from './cursorWatch';
import { applyDisplayInput } from './displayInputBridge';
import type { PublishingSource } from './hostCommands';
import { streamPlatform } from './platformStream';
import { qualityChange } from './quality';
import { ScreenLockGuard } from './screenLock';
import { applySimulatorInput, type SimulatorPanel } from './simulatorInputBridge';
import { windowInput } from './windowInput';

const {
  currentCursor,
  declareUserActivity,
  displayAsleep,
  displayPermissions,
  dropFiles,
  focusWindow,
  keyCodeForCode,
  listWindows,
  lockScreen,
  mainDisplay,
  openDisplayInput,
  openDisplayStream,
  openProcessAudio,
  openSimulatorInput,
  openSimulatorStream,
  openWindowStream,
  requestDisplayPermissions,
  screenLocked,
  supports,
  tapKey,
  typeText,
  windowAtPoint,
  windowFrame,
} = streamPlatform;

const ENCODER_REPORT_MS = 1000;

/** A phone's picture is capped to this many pixels on its long side, and to this frame rate. */
const ANDROID_MAX_SIZE = 1920;
const ANDROID_MAX_FPS = 60;

interface OpenedSource {
  /** A phone's controls: its clipboard goes through them. */
  android?: AndroidInput;
  applyInput?: (message: InputMessage) => void;
  closeInput: () => void;
  hinge?: (angle: number) => void;
  /** A window's app and title, for the streaming indicator. */
  name?: string;
  /** Width in points of the desktop or window captured, which the viewer scales the cursor by. */
  sourceWidth?: number;
  stopWatching?: () => void;
  stream: VideoStream;
}

/** Encode latencies kept between two stats drains: well over one second of frames. */
const MAX_ENCODE_SAMPLES = 600;

/** How a consent request goes on, past the viewer's name and credential. */
export interface ConsentRequest {
  /** The viewer asked to compare digits: it is trusting this Mac's changed key again. */
  confirmCode?: boolean;
  /** The person here is comparing digits: the viewer shows its own. */
  onCode: () => void;
  /** What the viewer wants: the desktop (absent), this Mac's Simulators, or only to pair. */
  scope?: 'pair' | 'simulator';
}

export interface ConsentAnswer {
  /** A credential to hand the viewer: its user allowed it from now on. */
  credential?: string;
  granted: boolean;
}

export interface PublisherCounters {
  /** Opus packets handed to the transport. */
  audioSent: number;
  captured: number;
  keyframeRequests: number;
  sent: number;
}

/**
 * The publishing end's application logic on top of the transport: answers the viewer's hello with
 * the sources it can stream, opens the selected one (capture, encoding, input) through the source
 * manager, feeds receiver reports into rate control and keyframe requests into the encoder. Sound
 * follows the viewer's switch; until it uses it, the desktop has sound and a Simulator has none
 * (its process tap asks the Mac's user for a permission the first time).
 */
export class PublisherController {
  readonly counters: PublisherCounters = {
    audioSent: 0,
    captured: 0,
    keyframeRequests: 0,
    sent: 0,
  };
  readonly encodeLatencies: number[] = [];

  private readonly session: PublisherSession;
  private readonly sources: SourceManager;
  private aimd = new AimdController(bitrateProfile('simulator', undefined));
  private link?: StreamLink;
  /** The viewer's limits on resolution and bitrate; they hold for every source it opens. */
  private quality: StreamQuality = {};
  private lastEncoderReportMs = -Infinity;
  private hello?: Extract<ControlMessage, { type: 'hello' }>;
  private stream?: VideoStream;
  private applyInput?: (message: InputMessage) => void;
  private hinge?: (angle: number) => void;
  /** The person at the Mac allowed the desktop in this session; switching back does not ask again. */
  private desktopAllowed = false;
  /** The person here let this viewer see the Simulators, in this session. */
  private simulatorsAllowed = false;
  /** The source being streamed. */
  private current?: StreamSource;
  /** The viewer's sound switch, once it has used it. */
  private audioChoice?: boolean;
  private simulatorAudio?: ProcessAudio;
  /** The streamed phone's controls, for its clipboard. */
  private android?: AndroidInput;
  /** Identifies the tap being opened, so a stale one is dropped when the source moved on. */
  private audioToken?: object;
  private readonly cursor = new CursorWatch(currentCursor, (message) =>
    this.session.sendControl(message),
  );
  private readonly screenLock = new ScreenLockGuard(
    {
      declareUserActivity,
      isDisplayAsleep: displayAsleep,
      isLocked: screenLocked,
      lock: lockScreen,
      tapKey,
      typeText,
    },
    (message) => this.session.sendControl(message),
  );
  /** Only ever the clipboard of what is streamed: the desktop's is reachable once it was allowed. */
  private readonly clipboard = new ClipboardServer({
    backend: () =>
      this.current?.kind === 'display' || this.current?.kind === 'window'
        ? supports.clipboard
          ? macClipboard
          : undefined
        : this.current?.kind === 'simulator'
          ? simulatorClipboard(this.current.udid)
          : this.current?.kind === 'android' && this.android
            ? androidClipboard(this.android.setClipboard)
            : undefined,
    send: (wire) => this.session.sendClipboard(wire),
    sync: new PublisherClipboardSync({
      allowed: () =>
        supports.clipboard &&
        this.desktopAllowed &&
        (this.current?.kind === 'display' || this.current?.kind === 'window'),
      pasteboard: macSyncPasteboard,
      send: (wire) => this.session.sendClipboard(wire),
    }),
  });

  /** Files go to the Mac, so only a viewer being shown its desktop may send them. */
  private readonly files = new FileReceiver({
    allowed: () =>
      supports.files &&
      this.desktopAllowed &&
      (this.current?.kind === 'display' || this.current?.kind === 'window'),
    directory: path.join(homedir(), 'Downloads'),
    place: (files, point) => this.placeFiles(files, point),
    maxBytes: () => (this.link === 'relay' ? this.options.relayQuota?.fileBytes : undefined),
    reveal: (file) => execFile('open', ['-R', file], () => {}),
    send: (wire) => this.session.sendFiles(wire),
  });

  constructor(
    private readonly options: {
      /** Where the host bundle ships its helpers: the scrcpy server pushed to a phone. */
      bundledDir?: string;
      /** Where a development build without that helper downloads it. */
      cacheDir: string;
      /** Xcode's location; only a Simulator source needs it. */
      developerDir: () => string;
      iceServers: IceServerInput[];
      /** The plan's relay limits; kept while the session goes through the relay. */
      relayQuota?: StreamRelayQuota;
      onPeerState?: (state: string) => void;
      /** Guides whoever sits at this Mac to a permission streaming lacks; else its pane opens. */
      onPermissionNeeded?: (permission: 'accessibility' | 'screen') => void;
      /** Who is watching what, for the streaming indicator on this Mac. */
      onPublishing?: (viewerName: string, source: PublishingSource | undefined) => void;
      /** Asks whether this viewer may see the desktop, presenting its unattended credential. */
      requestConsent: (
        viewerName: string,
        credential: string | undefined,
        request: ConsentRequest,
      ) => Promise<ConsentAnswer>;
      signaling: SignalingChannel;
    },
  ) {
    this.session = new PublisherSession({
      iceServers: options.iceServers,
      onClipboard: (raw) => void this.clipboard.onMessage(raw),
      onControl: (message) => this.onControl(message),
      onFiles: (raw) => void this.files.onMessage(raw),
      onInput: (message) => this.applyInput?.(message),
      onKeyframeRequest: () => {
        this.counters.keyframeRequests++;
        this.stream?.requestKeyframe();
      },
      onStateChange: options.onPeerState,
      onStats: (report) => {
        this.stream?.setBitrate(this.aimd.update(report, performance.now()));
        this.reportEncoder();
      },
      signaling: options.signaling,
    });
    this.sources = new SourceManager({
      authorize: (source) => this.authorize(source),
      boot: bootSimulator,
      display: () => ({ available: true }),
      // A viewer that cannot show phones never makes this Mac run adb.
      listAndroid: async () =>
        supports.android && this.hello?.android ? listAndroidDevices(await this.requireAdb()) : [],
      listSimulators: supports.simulators ? listSimulators : async () => [],
      open: (source, simulator, signal) => this.open(source, simulator, signal),
      platform: streamPlatform.name,
      sendControl: (message) => this.session.sendControl(message),
    });
  }

  get bitrate() {
    return this.aimd.current;
  }

  /** Stats from the native encoder, merged into the latency panel. */
  get encoderStats() {
    return this.stream?.stats() ?? { encoderDropped: 0, queueDropped: 0 };
  }

  close() {
    this.cursor.stop();
    this.screenLock.close();
    this.sources.close();
    this.clipboard.close();
    this.files.close();
    this.session.close();
  }

  private reportEncoder() {
    const now = performance.now();
    if (!this.stream || now - this.lastEncoderReportMs < ENCODER_REPORT_MS) return;
    this.lastEncoderReportMs = now;
    this.session.sendControl({ bitrate: this.aimd.current, link: this.link, type: 'encoder' });
  }

  private onControl(message: ControlMessage) {
    // A viewer that only pairs gets its answer and nothing else: no sources, no capture, no input.
    if (this.hello?.purpose === 'pair') return;
    if (message.type === 'hello' && message.purpose === 'pair') {
      this.hello = message;
      void this.pair();
      return;
    }
    if (message.type === 'hello') {
      this.hello = message;
      this.options.onPublishing?.(message.viewerName, undefined);
      void this.sources.sendSources();
      // Phones come and go (and get USB debugging allowed) while the viewer is open.
      if (message.android && supports.android) this.sources.watchPhones();
    } else if (message.type === 'select') {
      void this.sources.select(message.source);
    } else if (message.type === 'list-windows') {
      this.sendWindows();
    } else if (message.type === 'drop-hover') {
      this.session.sendControl(
        dropTargetFor({
          allowed: this.canPlaceFiles(),
          frame: this.sourceFrame(),
          point: message,
          windowAt: windowAtPoint,
        }),
      );
    } else if (message.type === 'audio') {
      this.audioChoice = message.enabled;
      this.applyAudio();
    } else if (message.type === 'quality') {
      this.setQuality(message);
    } else if (message.type === 'hinge') {
      this.hinge?.(message.angle);
    } else if (message.type === 'unlock') {
      this.unlockScreen(message.password);
    }
  }

  private setQuality({ maxBitrate, maxShortSide, scale }: StreamQuality) {
    const previous = this.quality;
    this.quality = { maxBitrate, maxShortSide, scale };
    if (!this.current) return;
    const change = qualityChange(this.current.kind, previous, this.quality);
    if (change === 'reopen') {
      void this.sources.select(this.current);
    } else if (change === 'retune') {
      this.aimd.setLimits(this.bitrateLimits(this.current.kind));
      this.stream?.setBitrate(this.aimd.current);
    }
  }

  /** The bitrate range for a source on this path, which also sets how fast packets may leave. */
  private bitrateLimits(kind: StreamSource['kind']) {
    const limits = limitBitrate(
      bitrateProfile(
        kind === 'simulator' || kind === 'android' ? 'simulator' : 'display',
        this.link,
      ),
      relayedCeiling(this.link, this.quality.maxBitrate, this.options.relayQuota?.bitrateMbps),
    );
    this.session.setPacing(pacingFor(this.link, limits.max));
    return limits;
  }

  // The password is the desktop's key: it is typed only for a viewer already shown the desktop.
  private unlockScreen(password: string) {
    const desktop = this.current?.kind === 'display' || this.current?.kind === 'window';
    if (
      !supports.unlock ||
      !this.desktopAllowed ||
      !desktop ||
      !displayPermissions().accessibility
    ) {
      this.session.sendControl({ outcome: 'not_allowed', type: 'unlock-result' });
      return;
    }
    void this.screenLock.unlock(password);
  }

  private audioEnabled() {
    if (!supports.audio) return false;
    const kind = this.current?.kind;
    if (kind === undefined || kind === 'android') return false; // a phone streams no sound yet
    return this.audioChoice ?? kind !== 'simulator';
  }

  /** Window titles are the desktop's content: they are listed only once the desktop is allowed. */
  private sendWindows() {
    if (!this.desktopAllowed) {
      this.session.sendControl({ type: 'windows', windows: [] });
      return;
    }
    try {
      this.session.sendControl({ type: 'windows', windows: toWindowEntries(listWindows()) });
    } catch (error) {
      this.session.sendControl({ type: 'windows', windows: [] });
      this.sendError('windows_unavailable', (error as Error).message);
    }
  }

  private sendAudio(packet: EncodedAudioPacket) {
    if (this.session.sendAudio(packet)) this.counters.audioSent++;
  }

  /**
   * Brings capture in line with the switch for the current source and tells the viewer. The
   * desktop's sound is captured with its picture and only gated here; a Simulator's needs a tap.
   */
  private applyAudio() {
    const source = this.current;
    if (!source) return;
    const enabled = this.audioEnabled();
    this.stopSimulatorAudio();
    if (enabled && source.kind === 'simulator') void this.startSimulatorAudio(source.udid);
    this.session.sendControl({ enabled, type: 'audio' });
  }

  private async startSimulatorAudio(udid: string) {
    const token = {};
    this.audioToken = token;
    try {
      const rootPid = await findSimulatorRootPid(udid);
      if (this.audioToken !== token) return;
      this.simulatorAudio = openProcessAudio(
        { rootPid },
        {
          onEvent: (event) => {
            if (event.type === 'audio-error') this.sendError('audio_unavailable', event.message);
          },
          onPacket: (packet) => this.sendAudio(packet),
        },
      );
    } catch (error) {
      if (this.audioToken === token) this.sendError('audio_unavailable', (error as Error).message);
    }
  }

  private async sendDeviceBody(udid: string) {
    try {
      const body = await readDeviceBody(udid);
      this.session.sendControl({ body, type: 'device-body', udid });
    } catch (error) {
      console.warn(`[streamHost] no device body for ${udid}:`, error);
    }
  }

  private stopSimulatorAudio() {
    this.audioToken = undefined;
    this.simulatorAudio?.close();
    this.simulatorAudio = undefined;
  }

  private sendError(code: string, message: string) {
    this.session.sendControl({ code, message, type: 'error' });
  }

  /**
   * The desktop, its windows and a phone plugged into the Mac need consent once per session; the
   * viewer sees it pending and the answer, and keeps any credential issued. Simulators are asked
   * about apart, once per session too unless the person here allowed this viewer from now on; a
   * viewer allowed the desktop sees them there anyway.
   */
  private async authorize(source: StreamSource) {
    if (this.desktopAllowed) return true;
    if (source.kind === 'simulator') return this.authorizeSimulators();
    this.session.sendControl({ state: 'pending', type: 'consent' });
    const answer = await this.options
      .requestConsent(this.hello?.viewerName ?? '', this.hello?.unattendedCredential, {
        confirmCode: this.hello?.confirmCode,
        onCode: () => this.session.sendControl({ state: 'confirm-code', type: 'consent' }),
      })
      .catch(() => ({ granted: false }) as ConsentAnswer);
    this.session.sendControl({ state: answer.granted ? 'granted' : 'denied', type: 'consent' });
    if (answer.credential) {
      this.session.sendControl({ credential: answer.credential, type: 'unattended-credential' });
    }
    this.desktopAllowed = answer.granted;
    return answer.granted;
  }

  /**
   * The viewer only pairs: the person here compares the digits and allows it from now on. It gets
   * its credential and the answer; nothing is listed or streamed, and the viewer closes the session.
   */
  private async pair() {
    this.session.sendControl({ state: 'pending', type: 'consent' });
    const answer = await this.options
      .requestConsent(this.hello?.viewerName ?? '', undefined, {
        onCode: () => this.session.sendControl({ state: 'confirm-code', type: 'consent' }),
        scope: 'pair',
      })
      .catch(() => ({ granted: false }) as ConsentAnswer);
    this.session.sendControl({ state: answer.granted ? 'granted' : 'denied', type: 'consent' });
    if (answer.credential)
      this.session.sendControl({ credential: answer.credential, type: 'unattended-credential' });
  }

  private async authorizeSimulators() {
    if (this.simulatorsAllowed) return true;
    this.session.sendControl({ state: 'pending', type: 'consent' });
    const answer = await this.options
      .requestConsent(this.hello?.viewerName ?? '', undefined, {
        onCode: () => this.session.sendControl({ state: 'confirm-code', type: 'consent' }),
        scope: 'simulator',
      })
      .catch(() => ({ granted: false }) as ConsentAnswer);
    this.session.sendControl({ state: answer.granted ? 'granted' : 'denied', type: 'consent' });
    this.simulatorsAllowed = answer.granted;
    return answer.granted;
  }

  /**
   * Starts capture, encoding and input for `source`. A new encoder session opens with parameter
   * sets and an IDR, and the first frame's `selected` tells the viewer to reconfigure its decoder.
   * A phone opens asynchronously: its helper is pushed and started over adb first.
   */
  private async open(
    source: StreamSource,
    simulator: SimulatorEntry | undefined,
    signal: AbortSignal,
  ): Promise<ActiveSource> {
    // Phone encoders are uneven at HEVC; H.264 is the one every Android device has.
    const codec =
      source.kind !== 'android' && supports.hevc && this.hello?.decoders.hevc ? 'hevc' : 'h264';
    this.session.useCodec(codec === 'hevc' ? 'h265' : 'h264');
    this.link = this.session.link;
    this.aimd = new AimdController(this.bitrateLimits(source.kind));
    let size: { height: number; width: number } | undefined;
    let active: ActiveSource | undefined;
    const handlers = {
      onEvent: (event: VideoStreamEvent) => {
        if (event.type !== 'stopped') return;
        // A closed window hands the viewer back the whole desktop, which it was allowed to see.
        if (this.current?.kind === 'window') {
          void this.sources.select({ kind: 'display' });
          return;
        }
        // Input and the clipboard go with the picture: nothing reaches a Mac the viewer cannot see.
        // Deferred, so the capture is not closed from inside its own callback.
        setImmediate(() => {
          if (active) this.sources.release(active);
        });
        this.sendError('source_stopped', event.message);
      },
      onFrame: (frame: EncodedVideoFrame) => {
        this.counters.captured++;
        // Drained by the loopback stats; a remote viewer never drains them, so they stay bounded.
        if (this.encodeLatencies.length < MAX_ENCODE_SAMPLES)
          this.encodeLatencies.push((frame.encodedUs - frame.captureUs) / 1000);
        if (size?.width !== frame.width || size.height !== frame.height) {
          size = { height: frame.height, width: frame.width };
          this.session.sendControl({ codec, ...size, source, type: 'selected' });
        }
        if (this.session.sendVideo(frame)) this.counters.sent++;
      },
    };

    const bind = (opened: OpenedSource) => {
      active = this.activate(source, opened, simulator);
      return active;
    };
    if (source.kind === 'android') {
      return this.openAndroid(source.serial, handlers, signal).then((opened) => {
        // Superseded while starting: close it without touching the newer source's stream and input.
        if (signal.aborted) {
          opened.stream.close();
          opened.closeInput();
          throw new SourceError('superseded', 'A newer source was selected.');
        }
        return bind(opened);
      });
    }
    if (source.kind === 'simulator') return bind(this.openSimulator(source.udid, codec, handlers));

    const permissions = this.requireScreenRecording();
    await this.screenLock.wakeForCapture(signal);
    signal.throwIfAborted();
    return bind(
      source.kind === 'display'
        ? this.openDisplay(codec, handlers, permissions)
        : this.openWindow(source.windowId, codec, handlers, permissions),
    );
  }

  /** Makes an opened capture the current source: input, cursor, sound and the indicator follow it. */
  private activate(
    source: StreamSource,
    opened: OpenedSource,
    simulator?: SimulatorEntry,
  ): ActiveSource {
    this.stream = opened.stream;
    this.applyInput = opened.applyInput;
    this.android = opened.android;
    this.hinge = opened.hinge;
    this.current = source;
    if (source.kind === 'simulator') void this.sendDeviceBody(source.udid);
    // Windows locks onto a secure desktop that injected keys cannot reach: no unlock form there.
    else if ((source.kind === 'display' || source.kind === 'window') && supports.unlock)
      this.screenLock.watch();
    if (opened.sourceWidth) this.cursor.watch(opened.sourceWidth);
    else this.cursor.stop();
    this.applyAudio();
    const viewerName = this.hello?.viewerName ?? '';
    this.options.onPublishing?.(
      viewerName,
      source.kind === 'display'
        ? source
        : source.kind === 'window' || source.kind === 'android'
          ? { kind: source.kind, name: opened.name ?? '' }
          : { kind: 'simulator', name: simulator?.name ?? source.udid },
    );
    return {
      close: () => {
        opened.stopWatching?.();
        // Input first: keys and buttons held on the computer are let go even if closing the
        // capture is slow.
        opened.closeInput();
        opened.stream.close();
        if (this.stream === opened.stream) {
          this.cursor.stop();
          this.stopSimulatorAudio();
          this.current = undefined;
          this.stream = undefined;
          this.applyInput = undefined;
          this.android = undefined;
          this.hinge = undefined;
          this.options.onPublishing?.(viewerName, undefined);
        }
      },
    };
  }

  private adbPath?: string;

  /** The user's own adb (it is not bundled), found once per host. */
  private async requireAdb() {
    this.adbPath ??= await findAdb();
    if (!this.adbPath) {
      throw new SourceError(
        'adb_missing',
        'adb was not found on the streamed computer. Install Android Platform Tools there.',
      );
    }
    return this.adbPath;
  }

  /** A phone on adb, mirrored and controlled through the scrcpy server. */
  private async openAndroid(
    serial: string,
    handlers: Parameters<typeof openAndroidStream>[1],
    signal: AbortSignal,
  ): Promise<OpenedSource> {
    const adb = await this.requireAdb();
    const [serverPath, phones] = await Promise.all([
      ensureScrcpyServer({ bundledDir: this.options.bundledDir, cacheDir: this.options.cacheDir }),
      listAndroidDevices(adb),
    ]);
    const { input, stream } = await openAndroidStream(
      {
        adb: adbFor(adb, serial),
        adbPath: adb,
        bitRate: this.aimd.current,
        maxFps: ANDROID_MAX_FPS,
        maxSize: ANDROID_MAX_SIZE,
        serial,
        serverPath,
      },
      handlers,
      signal,
    );
    return {
      android: input,
      applyInput: (message: InputMessage) => applyAndroidInput(input, message),
      closeInput: () => input.close(),
      name: phones.find((phone) => phone.serial === serial)?.model ?? serial,
      stream,
    };
  }

  private openSimulator(
    udid: string,
    codec: 'h264' | 'hevc',
    handlers: Parameters<typeof openSimulatorStream>[1],
  ): OpenedSource {
    const developerDir = this.options.developerDir();
    const input = openSimulatorInput(
      { developerDir, udid },
      {
        onEvent: (event) => {
          if (event.type === 'hid-error') this.sendError('input_unavailable', event.message);
        },
      },
    );
    let panel: SimulatorPanel | undefined;
    try {
      const stream = openSimulatorStream(
        {
          bitrate: this.aimd.current,
          codec,
          developerDir,
          lowLatency: true,
          udid,
        },
        {
          ...handlers,
          onEvent: (event) => {
            if (event.type === 'panel') panel = event;
            else handlers.onEvent?.(event);
          },
        },
      );
      return {
        applyInput: (message: InputMessage) => applySimulatorInput(input, message, panel),
        closeInput: () => input.close(),
        hinge: (angle) => input.hinge(angle),
        stream,
      };
    } catch (error) {
      input.close();
      throw error;
    }
  }

  /**
   * Missing Screen Recording fails the selection; missing Accessibility leaves it view-only. Either
   * way it is requested, which lists LobeHub in System Settings (an app that never asked is not
   * listed there, so the user would have nothing to turn on), and the matching pane opens on this
   * Mac for whoever sits at it.
   */
  private requireScreenRecording() {
    const permissions = requestDisplayPermissions();
    if (!permissions.screenRecording) {
      this.needPermission('screen');
      throw new SourceError(
        'screen_recording_denied',
        'LobeHub is not allowed to record the screen of the streamed Mac. Allow it under Privacy & Security → Screen Recording there.',
      );
    }
    return permissions;
  }

  private viewOnly() {
    this.needPermission('accessibility');
    this.sendError(
      'input_unavailable',
      'View only: LobeHub is not allowed to control the streamed Mac. Allow it in System Settings there; a guide is open on it.',
    );
  }

  private needPermission(permission: 'accessibility' | 'screen') {
    if (this.options.onPermissionNeeded) this.options.onPermissionNeeded(permission);
    else openPrivacySettings(permission === 'screen' ? 'ScreenCapture' : 'Accessibility');
  }

  /**
   * One window of the desktop, brought to the front so typed keys reach it. Its capture is
   * reopened when it changes size; when it closes, the stream falls back to the whole desktop.
   */
  private openWindow(
    windowId: number,
    codec: 'h264' | 'hevc',
    handlers: Parameters<typeof openWindowStream>[1],
    permissions: DisplayPermissions,
  ): OpenedSource {
    const frame = windowFrame(windowId);
    if (!frame) {
      throw new SourceError(
        'source_unavailable',
        'The window is no longer open on the streamed Mac.',
      );
    }
    const display = mainDisplay();
    const entry = listWindows().find((window) => window.id === windowId);
    const name = entry ? [entry.app, entry.title].filter(Boolean).join(' — ') : '';
    const stream = openWindowStream(
      {
        bitrate: this.aimd.current,
        codec,
        frameRate: 60,
        windowId,
        ...fitWindowSize(
          frame,
          atDensity(display, this.quality.scale),
          captureViewport(this.link, this.hello?.viewport, this.quality.scale),
          this.quality.maxShortSide,
        ),
      },
      {
        ...handlers,
        onAudio: (packet) => {
          if (this.audioEnabled()) this.sendAudio(packet);
        },
      },
    );
    focusWindow(windowId);
    const stopWatching = watchWindow({
      frame,
      onResize: () => void this.sources.select({ kind: 'window', windowId }),
      onTitle: (title) =>
        this.session.sendControl({
          type: 'window-title',
          window: toWindowEntry({ app: entry?.app ?? '', id: windowId, title }),
        }),
      read: () => windowFrame(windowId, true),
    });
    if (!permissions.accessibility) {
      this.viewOnly();
      return { closeInput: () => {}, name, sourceWidth: frame.width, stopWatching, stream };
    }
    const input = windowInput(openDisplayInput({ coordinates: 'global' }), {
      focus: () => focusWindow(windowId),
      frame: () => windowFrame(windowId),
    });
    return {
      applyInput: (message: InputMessage) => applyDisplayInput(input, message, keyCodeForCode),
      closeInput: () => input.close(),
      name,
      sourceWidth: frame.width,
      stopWatching,
      stream,
    };
  }

  /**
   * Drops saved files where the viewer let them go, as dragging them there with the mouse would: a
   * chat box attaches them, a Finder window copies them. Only for a viewer that controls the
   * desktop, since the drop moves this Mac's pointer.
   */
  private async placeFiles(files: string[], point: { x: number; y: number }): Promise<DropOutcome> {
    const frame = this.canPlaceFiles() ? this.sourceFrame() : null;
    if (!frame) return { dropped: false };
    return dropFiles(files, pointInFrame(frame, point));
  }

  /** Dropping moves this Mac's pointer: only for a viewer allowed to control its desktop. */
  private canPlaceFiles() {
    return this.desktopAllowed && this.applyInput !== undefined;
  }

  /** Where what is streamed is now, in global points; null for a Simulator or a phone. */
  private sourceFrame() {
    const source = this.current;
    if (source?.kind === 'window') return windowFrame(source.windowId);
    return source?.kind === 'display' ? mainDisplay() : null;
  }

  private openDisplay(
    codec: 'h264' | 'hevc',
    handlers: Parameters<typeof openDisplayStream>[1],
    permissions: DisplayPermissions,
  ): OpenedSource {
    const display = mainDisplay();
    const stream = openDisplayStream(
      {
        bitrate: this.aimd.current,
        codec,
        frameRate: 60,
        ...fitDisplaySize(
          atDensity(display, this.quality.scale),
          captureViewport(this.link, this.hello?.viewport, this.quality.scale),
          this.quality.maxShortSide,
        ),
      },
      {
        ...handlers,
        onAudio: (packet) => {
          if (this.audioEnabled()) this.sendAudio(packet);
        },
      },
    );
    if (!permissions.accessibility) {
      this.viewOnly();
      return { closeInput: () => {}, sourceWidth: display.width, stream };
    }
    const input = openDisplayInput();
    return {
      applyInput: (message: InputMessage) => applyDisplayInput(input, message, keyCodeForCode),
      closeInput: () => input.close(),
      sourceWidth: display.width,
      stream,
    };
  }
}
