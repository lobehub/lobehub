import type {
  ControlMessage,
  StreamSource,
  StreamWindowEntry,
} from '@lobechat/electron-client-ipc/streaming';

export type SourcesMessage = Extract<ControlMessage, { type: 'sources' }>;
export type SimulatorEntry = SourcesMessage['simulators'][number];
export type AndroidEntry = NonNullable<SourcesMessage['android']>[number];

/**
 * The picker value of the main display; `window:<id>` is one of its windows, `android:<serial>` a
 * phone on adb, anything else a udid.
 */
export const DISPLAY_SOURCE = 'display';
const WINDOW_PREFIX = 'window:';
const ANDROID_PREFIX = 'android:';

export const toSourceValue = (source: StreamSource) =>
  source.kind === 'display'
    ? DISPLAY_SOURCE
    : source.kind === 'window'
      ? `${WINDOW_PREFIX}${source.windowId}`
      : source.kind === 'android'
        ? `${ANDROID_PREFIX}${source.serial}`
        : source.udid;

export const fromSourceValue = (value: string): StreamSource => {
  if (value === DISPLAY_SOURCE) return { kind: 'display' };
  if (value.startsWith(ANDROID_PREFIX) && value.length > ANDROID_PREFIX.length) {
    return { kind: 'android', serial: value.slice(ANDROID_PREFIX.length) };
  }
  const windowId = value.startsWith(WINDOW_PREFIX)
    ? Number(value.slice(WINDOW_PREFIX.length))
    : NaN;
  return Number.isInteger(windowId) && windowId > 0
    ? { kind: 'window', windowId }
    : { kind: 'simulator', udid: value };
};

export const streamWindowTitle = ({
  connection,
  streaming,
  streamWindow,
  windows,
}: {
  connection: ViewerConnection;
  streaming?: string;
  streamWindow?: StreamWindowEntry;
  windows?: StreamWindowEntry[];
}) => {
  if (!streaming || connection === 'ended') return;
  const source = fromSourceValue(streaming);
  if (source.kind !== 'window') return;
  const entry =
    streamWindow?.id === source.windowId
      ? streamWindow
      : windows?.find(({ id }) => id === source.windowId);
  if (!entry) return;
  const { app, title } = entry;
  return title && app && title !== app ? `${title} — ${app}` : title || app || undefined;
};

/** The desktop or one of its windows: mouse input, and the desktop's place in the picker. */
export const isDesktopValue = (value: string | undefined) =>
  value === DISPLAY_SOURCE || !!value?.startsWith(WINDOW_PREFIX);

/** An Android phone: touch input like a Simulator, plus the wheel and Android's own buttons. */
export const isAndroidValue = (value: string | undefined) => !!value?.startsWith(ANDROID_PREFIX);

export const androidValue = (serial: string) => `${ANDROID_PREFIX}${serial}`;

type PublisherSupport = Pick<SourcesMessage, 'files' | 'platform' | 'windows'> | undefined;

/** The publisher lists and streams single windows: a Mac, not a Windows PC (`windows: false`). */
export const streamsWindows = (sources: PublisherSupport) => sources?.windows !== false;

/** The publisher takes dropped files: all but a Windows PC whose publisher predates them (`files: false`). */
export const takesFiles = (sources: PublisherSupport) => sources?.files !== false;

/** The source picker's heading over the desktop: what kind of computer it is. */
export const desktopGroupKey = (sources: PublisherSupport) =>
  sources?.platform === 'win32'
    ? ('streaming.source.groupPc' as const)
    : ('streaming.source.groupMac' as const);

/**
 * What the viewer streams when the publisher first lists its sources: the Simulator the window was
 * opened for, else the desktop. A viewer opened for a Simulator that is gone stays with Simulators
 * while one is booted: showing the desktop asks the person at the Mac.
 */
export const pickInitialSource = (
  sources: Pick<SourcesMessage, 'display' | 'simulators'>,
  options: { preferredUdid?: string; simulatorsOnly?: boolean } = {},
): string | undefined => {
  const { preferredUdid, simulatorsOnly = false } = options;
  const preferred = sources.simulators.find((simulator) => simulator.udid === preferredUdid)?.udid;
  if (preferred) return preferred;
  const booted = sources.simulators.find((simulator) => simulator.state === 'booted')?.udid;
  const desktop = !simulatorsOnly && sources.display.available ? DISPLAY_SOURCE : undefined;
  return preferredUdid ? (booted ?? desktop) : (desktop ?? booted);
};

export type ViewerConnection = 'connected' | 'connecting' | 'ended' | 'reconnecting';

/**
 * The title bar's connection state from the PeerConnection's. `disconnected` is ICE trying again
 * (the session manager ends the session if it stays down), so it reads as reconnecting; `failed` and
 * `closed` are followed by the host's `ended`.
 */
export const connectionFromPeerState = (
  state: string,
  previous: ViewerConnection,
): ViewerConnection => {
  if (previous === 'ended') return 'ended';
  switch (state) {
    case 'connected': {
      return 'connected';
    }
    case 'disconnected': {
      return 'reconnecting';
    }
    case 'new':
    case 'connecting': {
      return previous === 'connected' ? 'reconnecting' : 'connecting';
    }
    default: {
      return previous;
    }
  }
};

const END_REASONS = [
  'busy',
  'connect_timeout',
  'connection_failed',
  'connection_lost',
  'disconnected_on_host',
  'host_exited',
  'host_start_failed',
  'local_network_denied',
  'not_personal',
  'peer_closed',
  'peer_local_network_denied',
  'relay_unavailable',
  'replaced',
  'self',
  'signed_out',
  'target_cannot_stream',
  'target_offline',
  'viewer_closed',
] as const;
export type StreamEndReason = (typeof END_REASONS)[number] | 'unknown';

/** Sorts the session's end reason into the ones the viewer words; anything else is `unknown`. */
export const toEndReason = (reason: string): StreamEndReason =>
  (END_REASONS as readonly string[]).includes(reason) ? (reason as StreamEndReason) : 'unknown';

const ERROR_CODES = [
  'adb_missing',
  'audio_unavailable',
  'boot_failed',
  'consent_denied',
  'input_unavailable',
  'screen_recording_denied',
  'source_stopped',
  'source_unavailable',
  'windows_unavailable',
] as const;
export type StreamErrorCode = (typeof ERROR_CODES)[number] | 'unknown';

/** Sorts a publisher error code into the ones the viewer words; anything else is `unknown`. */
export const toErrorCode = (code: string): StreamErrorCode =>
  (ERROR_CODES as readonly string[]).includes(code) ? (code as StreamErrorCode) : 'unknown';

/**
 * Errors that leave nothing streaming: the chosen source never opened after the Mac had already
 * closed the previous one, or the streamed one stopped. A refused desktop (`consent_denied`) is
 * asked before closing anything.
 */
const FAILURES_AFTER_CLOSING: Partial<Record<StreamErrorCode, true>> = {
  boot_failed: true,
  screen_recording_denied: true,
  source_stopped: true,
  source_unavailable: true,
};

export const endsStreaming = (code: StreamErrorCode) => FAILURES_AFTER_CLOSING[code] === true;

export const isCapabilityWarning = (code: StreamErrorCode | undefined) =>
  code === 'input_unavailable' || code === 'audio_unavailable';
