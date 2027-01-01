import { z } from 'zod';

// Messages exchanged on the stream's DataChannels. Every message from the peer is untrusted input:
// it is parsed here before anything acts on it, and a message that does not parse is ignored.

export const STREAM_PROTOCOL_VERSION = 1;

const unit = z.number().min(0).max(1);
const point = z.object({ x: unit, y: unit });
const pressPhase = z.enum(['down', 'up']);

export const streamSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('display') }),
  z.object({ kind: z.literal('simulator'), udid: z.string().min(1) }),
  z.object({ kind: z.literal('window'), windowId: z.number().int().positive() }),
  // An Android phone plugged into the publisher, by its adb serial.
  z.object({ kind: z.literal('android'), serial: z.string().min(1).max(128) }),
]);
export type StreamSource = z.infer<typeof streamSourceSchema>;

export const streamLinkSchema = z.enum(['lan', 'direct', 'relay']);
export type StreamLink = z.infer<typeof streamLinkSchema>;

const simulatorEntry = z.object({
  name: z.string(),
  runtime: z.string(),
  state: z.enum(['booted', 'booting', 'shutdown']),
  udid: z.string(),
});

const androidEntry = z.object({
  /** e.g. `Pixel 9` */
  model: z.string().max(200),
  serial: z.string().max(128),
  /** `unauthorized`: the phone has not accepted this computer's USB debugging key yet. */
  state: z.enum(['device', 'unauthorized', 'offline']),
});
export type StreamAndroidEntry = z.infer<typeof androidEntry>;

const points = z.number().finite().min(0).max(8192);

// Multi-window streaming: a viewer that says `windows: true` in hello may stream several windows at
// once, each on its own SSRC of the one video track. Ids are CGWindowIDs.
const windowId = z.number().int().positive().max(0xff_ff_ff_ff);
const bundleId = z.string().min(1).max(255);
const screenPoints = z.number().finite().min(-65_536).max(65_536);
const windowSize = z.number().finite().positive().max(65_536);
/** A window's frame in the publisher's global screen points, y down. */
const windowFrame = z.object({
  height: windowSize,
  width: windowSize,
  x: screenPoints,
  y: screenPoints,
});
export type StreamWindowFrame = z.infer<typeof windowFrame>;

const windowEntry = z.object({
  app: z.string().max(200),
  /** The app's bundle id, which names its proxy app on a native viewer; absent from older publishers. */
  bundleId: z.string().max(255).optional(),
  /** Where it is, for the outline mode; absent from older publishers. */
  frame: windowFrame.optional(),
  id: z.number().int().positive(),
  title: z.string().max(500),
});
export type StreamWindowEntry = z.infer<typeof windowEntry>;

/** A remote app's menu item; `items` makes it a submenu, a separator has no title. */
export interface StreamMenuItem {
  checked?: boolean;
  enabled: boolean;
  items?: StreamMenuItem[];
  /** The key equivalent's character (lowercase for a letter; shift is a modifier). */
  key?: string;
  modifiers?: ('command' | 'control' | 'option' | 'shift')[];
  separator?: boolean;
  title: string;
}
const menuItem: z.ZodType<StreamMenuItem> = z.lazy(() =>
  z.object({
    checked: z.boolean().optional(),
    enabled: z.boolean(),
    items: z.array(menuItem).max(500).optional(),
    key: z.string().max(16).optional(),
    modifiers: z
      .array(z.enum(['command', 'shift', 'option', 'control']))
      .max(4)
      .optional(),
    separator: z.boolean().optional(),
    title: z.string().max(300),
  }),
);

const windowingSchemas = [
  // viewer → publisher: stream this window too (answered with `window-stream`), stop streaming it,
  // bring it to the front, give it this size, press one of its title bar buttons.
  z.object({ alpha: z.boolean().optional(), type: z.literal('open-window'), windowId }),
  z.object({ type: z.literal('close-window'), windowId }),
  z.object({ type: z.literal('focus-window'), windowId }),
  z.object({ height: windowSize, type: z.literal('resize-window'), width: windowSize, windowId }),
  z.object({
    action: z.enum(['close', 'minimize', 'zoom']),
    type: z.literal('window-action'),
    windowId,
  }),
  // viewer → publisher: start or quit an app, ask for its icon.
  z.object({ bundleId, type: z.literal('launch-app') }),
  z.object({ bundleId, type: z.literal('quit-app') }),
  z.object({ bundleId, type: z.literal('app-icon') }),
  // publisher → viewer
  z.object({ bundleId, png: z.string().max(524_288), type: z.literal('app-icon-data') }),
  // viewer → publisher: the app's menu bar, for its proxy app; publisher → viewer: its menus after
  // the Apple menu (its own first). viewer → publisher: press the item at `path`, shown as `title`.
  z.object({ bundleId, type: z.literal('app-menu') }),
  z.object({ bundleId, menus: z.array(menuItem).max(64), type: z.literal('app-menu-data') }),
  z.object({
    bundleId,
    path: z.array(z.number().int().min(0).max(499)).min(1).max(6),
    title: z.string().max(300),
    type: z.literal('menu-action'),
  }),
  z.object({
    /** LZFSE-compressed 8-bit popup alpha, base64 encoded. Missing means opaque. */
    alpha: z.string().max(32_768).optional(),
    codec: z.enum(['h264', 'hevc']),
    height: z.number().int().positive(),
    ssrc: z.number().int().min(0).max(0xff_ff_ff_ff),
    type: z.literal('window-stream'),
    width: z.number().int().positive(),
    windowId,
  }),
  /** A new window of a followed app; `parentId`: it belongs to that window (a menu, popover, panel). */
  z.object({
    /** The part of `frame` that is the window (a menu); the rest of its picture is room for a shadow. */
    content: windowFrame.optional(),
    frame: windowFrame,
    parentId: windowId.optional(),
    type: z.literal('window-opened'),
    window: windowEntry,
  }),
  z.object({ type: z.literal('window-closed'), windowId }),
  z.object({
    /** Where macOS shows them while the window is captured (its screen-sharing badge), what the viewer covers. */
    badge: windowFrame.optional(),
    /** Its close, minimize and zoom buttons from its top left; the viewer draws its own over them. */
    buttons: windowFrame.optional(),
    /** The title bar colour around them, what covers the screen-sharing badge macOS puts there. */
    buttonsBackground: z
      .string()
      .regex(/^#[\da-f]{6}$/)
      .optional(),
    /** How round its corners are, in points; the viewer rounds its window as much. */
    cornerRadius: z.number().min(0).max(100).optional(),
    frame: windowFrame,
    type: z.literal('window-frame'),
    windowId,
  }),
  /**
   * Where streamed windows are: `virtual` on a display of their own, side by side; `in-place`
   * where they were (no virtual display), so hover and scroll may reach a window in front.
   */
  z.object({ mode: z.enum(['virtual', 'in-place']), type: z.literal('window-placement') }),
  /** This audio SSRC carries that app's sound (its windows are streamed); its proxy app plays it. */
  z.object({
    bundleId,
    ssrc: z.number().int().min(0).max(0xff_ff_ff_ff),
    type: z.literal('app-audio'),
  }),
] as const;

const deviceScreenSchema = z.object({
  height: points.positive(),
  radius: points,
  width: points.positive(),
  x: points,
  y: points,
});

const deviceBodySchema = z.object({
  buttons: z
    .array(z.object({ length: points, offset: points, side: z.enum(['left', 'right', 'top']) }))
    .max(16),
  // A foldable opened flat; everything else describes it closed, with its hinge on the left.
  fold: z
    .object({
      height: points.positive(),
      hingeRadius: points,
      screen: deviceScreenSchema,
      width: points.positive(),
    })
    .optional(),
  height: points.positive(),
  homeButton: z.object({ diameter: points, y: points }).optional(),
  // The device type, e.g. `iPhone 17 Pro`: a Simulator's own name is the user's to choose.
  model: z.string().max(200),
  radius: points,
  screen: deviceScreenSchema,
  width: points.positive(),
});
export type DeviceBody = z.infer<typeof deviceBodySchema>;

const qualityLimits = z.object({
  /** Bits per second the publisher may climb to; what it sends still follows the network. */
  maxBitrate: z.number().int().min(100_000).max(200_000_000).optional(),
  /** Pixels on the picture's shorter side, e.g. 1080 for 1080p. The desktop and windows only. */
  maxShortSide: z.number().int().min(240).max(4320).optional(),
  /**
   * Pixels per point for the desktop and windows. 2 sends a Retina Mac's full detail whatever the
   * viewer's screen, 1 one pixel per point. Left out, the full detail goes over the LAN and elsewhere
   * the picture is no larger than the viewer's screen.
   */
  scale: z.union([z.literal(1), z.literal(2)]).optional(),
});
/** The viewer's limits on the picture; one left out is up to the publisher. */
export type StreamQuality = z.infer<typeof qualityLimits>;
export type StreamScale = NonNullable<StreamQuality['scale']>;

/** 0..1 of the streamed picture. */
const pictureUnit = z.number().min(0).max(1);

const controlSchema = z.discriminatedUnion('type', [
  // viewer → publisher: files are being dragged over this point of the picture; answered with
  // `drop-target`. A publisher that cannot drop never answers.
  z.object({ type: z.literal('drop-hover'), x: pictureUnit, y: pictureUnit }),
  // publisher → viewer: where files let go at the last `drop-hover` would land. `rect` is the window
  // there (0..1 of the picture), absent over the desktop; `droppable` is false when only Downloads
  // would get them.
  z.object({
    app: z.string().max(256).optional(),
    droppable: z.boolean(),
    rect: z
      .object({ height: pictureUnit, width: pictureUnit, x: pictureUnit, y: pictureUnit })
      .optional(),
    type: z.literal('drop-target'),
  }),
  // viewer → publisher
  z.object({
    /**
     * The viewer can show phones: only then does the publisher ask adb for them, so a Mac with adb
     * installed runs nothing new for a viewer that predates Android sources.
     */
    android: z.boolean().optional(),
    /**
     * The viewer is trusting this Mac's changed identity key again: the person here is asked with
     * the six digits to compare, even when the viewer holds an unattended credential.
     */
    confirmCode: z.boolean().optional(),
    decoders: z.object({ h264: z.boolean(), hevc: z.boolean() }),
    protocol: z.number().int(),
    /**
     * `pair`: the viewer only pairs. The publisher asks the person there to compare the six digits
     * and allow this device from now on, streams nothing, and lists no sources; a publisher that
     * lists them predates pairing.
     */
    purpose: z.literal('pair').optional(),
    type: z.literal('hello'),
    unattendedCredential: z.string().max(128).optional(),
    viewerName: z.string().max(200),
    /** The viewer can stream several windows at once. */
    windows: z.boolean().optional(),
    /** The viewer's screen in pixels: the main display is never captured larger than this. */
    viewport: z
      .object({
        height: z.number().int().positive().max(16_384),
        width: z.number().int().positive().max(16_384),
      })
      .optional(),
  }),
  z.object({ source: streamSourceSchema, type: z.literal('select') }),
  // viewer → publisher: the desktop's windows, answered with `windows` once the desktop is allowed.
  z.object({ type: z.literal('list-windows') }),
  // viewer → publisher: the sound switch; publisher → viewer: whether sound is now on.
  z.object({ enabled: z.boolean(), type: z.literal('audio') }),
  // viewer → publisher: replaces all limits sent before
  qualityLimits.extend({ type: z.literal('quality') }),
  z.object({ type: z.literal('bye') }),
  // viewer → publisher: how far a foldable Simulator is opened, 0 closed and 180 flat
  z.object({ angle: z.number().min(0).max(180), type: z.literal('hinge') }),
  // viewer → publisher: keep the Mac's Dock shown while this viewer has the desktop, auto-hide or not
  z.object({ enabled: z.boolean(), type: z.literal('show-dock') }),
  // viewer → publisher
  z.object({ password: z.string().min(1).max(512), type: z.literal('unlock') }),
  // either direction: round-trip probe for the latency panel's `net` segment, echoed verbatim
  z.object({ t: z.number(), type: z.literal('ping') }),
  z.object({ t: z.number(), type: z.literal('pong') }),
  // publisher → viewer
  z.object({
    /** Phones on adb; absent from publishers that predate Android sources. */
    android: z.array(androidEntry).max(64).optional(),
    androidUnavailableReason: z.string().optional(),
    display: z.object({ available: z.boolean(), reason: z.string().optional() }),
    /** Follows `show-dock`; absent from publishers that predate it and from PCs. */
    dock: z.boolean().optional(),
    /**
     * False: dropped files are not taken (a Windows PC whose publisher predates them). True from a
     * Windows PC that takes them; absent from Macs, which all do.
     */
    files: z.boolean().optional(),
    /**
     * The publisher's `process.platform`; absent from publishers that predate it, which are all
     * Macs. A Mac viewer rewrites ⌘ for a `win32` publisher.
     */
    platform: z.string().max(32).optional(),
    /** Follows `quality`; absent from publishers that predate it. */
    quality: z.boolean().optional(),
    /** Follows `quality.scale`; absent from publishers that predate it. */
    scale: z.boolean().optional(),
    simulators: z.array(simulatorEntry),
    simulatorsUnavailableReason: z.string().optional(),
    type: z.literal('sources'),
    /**
     * True: the publisher can stream several windows at once. False: it lists and streams no single
     * windows (a Windows PC). Absent from publishers that predate it, which stream one at a time.
     */
    windows: z.boolean().optional(),
  }),
  z.object({
    codec: z.enum(['h264', 'hevc']),
    height: z.number().int().positive(),
    source: streamSourceSchema,
    type: z.literal('selected'),
    width: z.number().int().positive(),
  }),
  z.object({ body: deviceBodySchema, type: z.literal('device-body'), udid: z.string().min(1) }),
  z.object({ type: z.literal('window-title'), window: windowEntry }),
  z.object({
    /** The main display's frame, for placing the windows' frames on its picture. */
    display: windowFrame.optional(),
    launchBundleId: bundleId.optional(),
    launchFailure: z.enum(['missing', 'failed', 'noWindow', 'listFailed']).optional(),
    type: z.literal('windows'),
    windows: z.array(windowEntry).max(500),
  }),
  z.object({
    bitrate: z.number().int().positive(),
    link: streamLinkSchema.optional(),
    type: z.literal('encoder'),
  }),
  /**
   * `confirm-code`: still pending, and the person at the Mac is comparing the six digits; the
   * viewer shows its own. Sent only to a viewer that signed its session.
   */
  z.object({
    state: z.enum(['pending', 'confirm-code', 'granted', 'denied']),
    type: z.literal('consent'),
  }),
  z.object({
    type: z.literal('boot-progress'),
    udid: z.string(),
    state: z.enum(['booting', 'booted', 'failed']),
  }),
  z.object({ credential: z.string().max(128), type: z.literal('unattended-credential') }),
  z.object({ locked: z.boolean(), type: z.literal('screen-lock') }),
  // Size, hotspot and sourceWidth in points of what is streamed; png only the first time an id is sent.
  z.object({
    height: z.number().positive().max(512),
    hotX: z.number().min(0).max(512),
    hotY: z.number().min(0).max(512),
    id: z.string().min(1).max(64),
    png: z.string().max(262_144).optional(),
    sourceWidth: z.number().positive().max(65_536),
    type: z.literal('cursor'),
    width: z.number().positive().max(512),
  }),
  z.object({
    outcome: z.enum(['unlocked', 'still_locked', 'not_allowed']),
    type: z.literal('unlock-result'),
  }),
  z.object({ code: z.string(), message: z.string(), type: z.literal('error') }),
  ...windowingSchemas,
]);
export type ControlMessage = z.infer<typeof controlSchema>;

const inputSchema = z.discriminatedUnion('t', [
  // Touch phases go on the reliable channel except `move`, which may also come on the pointer channel.
  z.object({
    phase: z.enum(['down', 'move', 'up']),
    points: z.array(point).min(1).max(2),
    s: z.number().int(),
    t: z.literal('touch'),
  }),
  z.object({
    button: z.enum(['left', 'right', 'middle']),
    phase: pressPhase,
    s: z.number().int(),
    t: z.literal('mouse'),
    /** The streamed window the coordinates belong to; absent: the selected source. */
    windowId: windowId.optional(),
    x: unit,
    y: unit,
  }),
  z.object({
    s: z.number().int(),
    t: z.literal('mouse-move'),
    windowId: windowId.optional(),
    x: unit,
    y: unit,
  }),
  z.object({
    dx: z.number().finite(),
    dy: z.number().finite(),
    /** The scroll that coasts on after a trackpad's fingers lift. */
    momentum: z.enum(['began', 'changed', 'ended']).optional(),
    /** A trackpad's; with `momentum`, absent from a mouse wheel. */
    phase: z.enum(['began', 'changed', 'ended', 'cancelled', 'mayBegin']).optional(),
    s: z.number().int(),
    t: z.literal('wheel'),
    windowId: windowId.optional(),
    x: unit,
    y: unit,
  }),
  // A trackpad gesture over the picture, as the viewer's Mac recognised it.
  z.object({
    /** swipe: -1, 0 or 1 on each axis, as NSEvent's deltaX and deltaY. */
    dx: z.number().min(-1).max(1).optional(),
    dy: z.number().min(-1).max(1).optional(),
    /**
     * The Dock's swipes (three or four fingers) the viewer's Mac takes in full screen: spaceSwipe
     * follows the fingers between spaces (phases, value, velocity); missionControl and appExpose are
     * what up and down open. spaceLeft and spaceRight are the View menu's, one whole swipe each.
     */
    kind: z.enum([
      'magnify',
      'rotate',
      'smartMagnify',
      'swipe',
      'spaceSwipe',
      'spaceLeft',
      'spaceRight',
      'missionControl',
      'appExpose',
    ]),
    /** magnify, rotate and spaceSwipe; the others are single events. */
    phase: z.enum(['began', 'changed', 'ended', 'cancelled']).optional(),
    s: z.number().int(),
    t: z.literal('gesture'),
    /**
     * magnify: the change in scale (0.1 is 10% larger); rotate: degrees, counterclockwise;
     * spaceSwipe: how far the fingers have gone, in spaces, toward the space on the right.
     */
    value: z.number().finite().optional(),
    /** spaceSwipe ended: how fast they were going, spaces a second toward the right. */
    velocity: z.number().finite().optional(),
    windowId: windowId.optional(),
    x: unit,
    y: unit,
  }),
  // KeyboardEvent.code: the physical key, mapped to the target's key codes by the publisher.
  z.object({
    code: z.string().max(32),
    phase: pressPhase,
    s: z.number().int(),
    t: z.literal('key'),
    windowId: windowId.optional(),
  }),
  z.object({
    // `back` and `appSwitch` exist on Android only; a Simulator ignores them.
    name: z.enum(['appSwitch', 'back', 'home', 'lock', 'siri', 'volumeDown', 'volumeUp']),
    phase: pressPhase,
    s: z.number().int(),
    t: z.literal('button'),
  }),
]);
export type InputMessage = z.infer<typeof inputSchema>;

const statsSchema = z.object({
  /** Change in one-way delay over the interval; positive means queues are growing. */
  delayGradientMs: z.number().finite(),
  intervalMs: z.number().positive(),
  lost: z.number().int().min(0),
  receivedBytes: z.number().int().min(0),
  receivedPackets: z.number().int().min(0),
  t: z.literal('rx'),
});
export type StatsReport = z.infer<typeof statsSchema>;

const parseWith =
  <T>(schema: z.ZodType<T>) =>
  (text: string): T | undefined => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    const result = schema.safeParse(value);
    return result.success ? result.data : undefined;
  };

export const parseControlMessage = parseWith(controlSchema);
export const parseInputMessage = parseWith(inputSchema);
export const parseStatsReport = parseWith(statsSchema);
