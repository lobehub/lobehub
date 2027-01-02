import { streamIdentitySchema } from '@lobechat/electron-client-ipc/streaming';
import { z } from 'zod';

// The local link between LobeHub's main process and the native streaming helper
// (apps/stream-mac, StreamHelper): newline-delimited JSON over a unix socket in userData. The
// process model is the one approved for the stream host daemon: the app starts the helper detached,
// keeps it fed with the sign-in and the unattended viewers, answers its consent requests, and on
// quit says whether it is coming back. Swift mirrors these shapes; both sides test the fixtures in
// __fixtures__/helper-protocol.

/** Bumped whenever a message changes shape; an app and a helper that disagree do not talk. */
export const NATIVE_HELPER_PROTOCOL = 1;

/**
 * What each side says it does on top of the protocol, in its hello and welcome. `stream-identity`:
 * the app signs for the helper (sign-request), pushes the pinned peer keys and binds unattended
 * viewers to them; the helper checks every description and asks before it sends one. A side that
 * does not say it gets none of these messages.
 */
export const HELPER_FEATURES = ['stream-identity'] as const;
/**
 * Said by a helper in its welcome: it draws LobeHub's consent panel itself, natively (consent-show),
 * and answers with the choice (consent-answer). The app decides what the panel says and what the
 * answer means; without it, the app shows its own window.
 */
export const CONSENT_PANEL_FEATURE = 'consent-panel';
/** The helper's LobeHub Remote pairs with other computers through the app (pair-start, pair-state). */
export const REMOTE_PAIR_FEATURE = 'remote-pair';
const featuresSchema = z.array(z.string().max(64)).max(16).optional();

const gatewayConfigSchema = z.object({
  deviceId: z.string().min(1),
  gatewayUrl: z.string().min(1),
  serverUrl: z.string().min(1),
  token: z.string().min(1),
  userId: z.string().min(1),
  /**
   * Windows: LobeHub's own proxy (http(s)://[user:password@]host:port), which its gateway
   * connection goes through; the publisher runs as SYSTEM and sees no proxy of the user's.
   */
  proxy: z.string().min(1).optional(),
});
/** What the helper needs to connect to Device Gateway as this device. */
export type HelperGatewayConfig = z.infer<typeof gatewayConfigSchema>;

const unattendedViewerSchema = z.object({
  grantedAt: z.number(),
  hash: z.string(),
  name: z.string(),
  /** The identity key the viewer was allowed with: its credential works only in a session it signs. */
  publicKey: z.string(),
});

/** One line of the message a stream identity signs: present, and no line break to forge another. */
const identityLine = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\n\r]*$/);

/**
 * What the helper asks the app to sign: the fields of one end of a stream session, never bytes.
 * The app adds its own device id and builds the message itself (see streamIdentityMessage).
 */
const signFieldsSchema = z.object({
  fingerprint: z.string().regex(/^sha-(256|384|512) [\dA-F]{2}(:[\dA-F]{2})+$/),
  peerDeviceId: identityLine,
  role: z.enum(['publisher', 'viewer']),
  sessionId: identityLine,
});
export type HelperSignFields = z.infer<typeof signFieldsSchema>;

const peerIdentitySchema = z.object({
  pinnedAt: z.number(),
  publicKey: z.string(),
  /** Publisher side: Simulators may be streamed to this viewer without asking. */
  simulatorAllowed: z.boolean().optional(),
  verified: z.enum(['code', 'tofu']),
});

/** What the helper found of the viewer's identity, for the consent dialog (see ConsentIdentity). */
const consentIdentitySchema = z.object({
  confirmCode: z.boolean().optional(),
  pairingCode: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  peerKey: z.string().optional(),
  status: z.enum(['changed', 'unsigned', 'verified']),
});

const consentChoiceSchema = z.enum(['allow', 'always', 'deny']);

/**
 * LobeHub's consent panel, every string already in LobeHub's language (see consentContent.ts).
 * `timer` holds "{s}" for the seconds left until `expiresAt` (epoch ms), when the request is declined.
 */
export const consentPanelSchema = z.object({
  actions: z
    .array(
      z.object({
        choice: consentChoiceSchema,
        label: z.string(),
        tone: z.enum(['primary', 'quiet', 'secondary']),
      }),
    )
    .min(1)
    .max(3),
  code: z.string().optional(),
  codeQuestion: z.string().optional(),
  detail: z.string(),
  expiresAt: z.number(),
  eyebrow: z.string(),
  eyebrowTone: z.literal('warning').optional(),
  here: z.enum(['laptop', 'monitor', 'smartphone']),
  message: z.string(),
  note: z
    .object({ body: z.string(), title: z.string(), tone: z.enum(['info', 'warning']) })
    .optional(),
  platform: z.enum(['mac', 'win']),
  timer: z.string(),
  viewerChanged: z.boolean(),
  windowTitle: z.string(),
});
export type ConsentPanelContent = z.infer<typeof consentPanelSchema>;

const sourceSchema = z.union([
  z.object({ kind: z.literal('display') }),
  z.object({ kind: z.enum(['android', 'simulator', 'window']), name: z.string() }),
]);

const hex32 = z.string().regex(/^[\da-f]{64}$/);

/** App → helper. */
export const appToHelperSchema = z.discriminatedUnion('type', [
  z.object({
    appVersion: z.string(),
    features: featuresSchema,
    /** LobeHub's language, for what the Windows publisher shows on screen (its presence pill). */
    locale: z.string().max(35).optional(),
    protocol: z.number().int(),
    type: z.literal('hello'),
  }),
  /**
   * Windows: the app's first message, a fresh random nonce. The pipe's name could have been taken
   * by another process before the service's publisher started, so nothing else (the sign-in above
   * all) goes out before the publisher proves it holds the secret this app gave the service.
   */
  z.object({ nonce: hex32, type: z.literal('challenge') }),
  /** Windows: the app's answer to the publisher's nonce: HMAC-SHA256 of "app:" + nonce, hex. */
  z.object({ mac: hex32, type: z.literal('challenge-proof') }),
  /** Signed in (or the token was refreshed); absent when signed out. */
  z.object({ config: gatewayConfigSchema.optional(), type: z.literal('gateway') }),
  /** The unattended viewers allowed on this Mac (hashes only), for when the app is away. */
  z.object({ type: z.literal('viewers'), viewers: z.record(z.string(), unattendedViewerSchema) }),
  z.object({
    credential: z.string().optional(),
    granted: z.boolean(),
    requestId: z.number().int(),
    type: z.literal('consent-result'),
  }),
  z.object({ sessionId: z.string(), type: z.literal('end-session') }),
  /** The person at this Mac is comparing the six digits: the viewer shows its own. */
  z.object({
    requestId: z.number().int(),
    state: z.literal('confirm-code'),
    type: z.literal('consent-progress'),
  }),
  /**
   * The keys of the devices this one streamed with, pinned on first use, for the helper to check
   * descriptions with while the app is away. Public keys: nothing secret.
   */
  z.object({
    identities: z.record(z.string(), peerIdentitySchema),
    type: z.literal('peer-identities'),
  }),
  /** The app's answer to a sign-request: the identity to attach, or why there is none. */
  z.object({
    error: z.enum(['no_identity', 'signed_out']).optional(),
    identity: streamIdentitySchema.optional(),
    requestId: z.number().int(),
    type: z.literal('sign-result'),
  }),
  /** Show another Mac: the helper makes (or refreshes) its viewer app and opens it. */
  z.object({
    deviceId: z.string().min(1),
    name: z.string(),
    relayOnly: z.boolean().optional(),
    /** Trust the Mac's changed identity key again, once both screens showed the same digits. */
    retrust: z.boolean().optional(),
    type: z.literal('open-viewer'),
    /** One of its Simulators to show first. */
    udid: z.string().min(1).max(64).optional(),
  }),
  /** Show the permissions window, in LobeHub's language (`zh-CN`, `en-US`…). */
  z.object({ locale: z.string().max(35).optional(), type: z.literal('show-permissions') }),
  /** Show LobeHub's consent panel; the helper answers with consent-answer. */
  z.object({
    content: consentPanelSchema,
    requestId: z.number().int(),
    type: z.literal('consent-show'),
  }),
  /** Close a consent panel (the viewer left, or time ran out): no answer follows. */
  z.object({ requestId: z.number().int(), type: z.literal('consent-dismiss') }),
  /**
   * How a pairing of this device goes (one LobeHub Remote asked for, or any other): the six digits
   * once both ends signed, then paired or failed and why. For LobeHub Remote's pair sheet.
   */
  z.object({
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    deviceId: z.string().min(1),
    reason: z.string().max(64).optional(),
    sessionId: z.string().min(1),
    stage: z.enum(['connecting', 'code', 'paired', 'failed']),
    type: z.literal('pair-state'),
  }),
  /** The app is restarting (update, relaunch): keep the sessions until it is back. */
  z.object({ type: z.literal('keep') }),
  /** The user quit the app: end every session and exit. */
  z.object({ type: z.literal('stop') }),
  /** The app runs newer code: exit once no session is live, so the app starts a new helper. */
  z.object({ type: z.literal('retire') }),
  /** What other Macs issued this device for unattended access, by Mac: its viewer apps' sessions use them. */
  z.object({
    credentials: z.record(z.string(), z.string().max(128)),
    type: z.literal('viewer-credentials'),
  }),
]);
export type AppToHelper = z.infer<typeof appToHelperSchema>;

/** Helper → app. */
export const helperToAppSchema = z.discriminatedUnion('type', [
  /**
   * Windows: HMAC-SHA256 of the challenge's nonce (its hex text) under the install's secret, hex,
   * and the publisher's own nonce, which the app answers with a challenge-proof.
   */
  z.object({ mac: hex32, nonce: hex32, type: z.literal('challenge-response') }),
  z.object({
    features: featuresSchema,
    helperVersion: z.string(),
    pid: z.number().int(),
    protocol: z.number().int(),
    type: z.literal('welcome'),
  }),
  /** Whether the helper's own gateway connection is up, i.e. stream opens can reach it. */
  z.object({ ready: z.boolean(), type: z.literal('gateway-status') }),
  z.object({
    credential: z.string().optional(),
    /** Absent: the helper checks no identities, and the viewer counts as unsigned. */
    identity: consentIdentitySchema.optional(),
    requestId: z.number().int(),
    /** What the viewer wants to see: the desktop (absent) or this Mac's Simulators. */
    /** Absent: the desktop. `pair`: allow this viewer from now on, streaming nothing. */
    scope: z.enum(['pair', 'simulator']).optional(),
    type: z.literal('consent-request'),
    viewerDeviceId: z.string(),
    viewerName: z.string(),
  }),
  /** The session a consent request was for ended: close its dialog; an answer now trusts nothing. */
  z.object({ requestId: z.number().int(), type: z.literal('consent-cancel') }),
  /** Sign this end of a stream session with the app's device identity. */
  z.object({
    fields: signFieldsSchema,
    requestId: z.number().int(),
    type: z.literal('sign-request'),
  }),
  /**
   * The helper met a device's key for the first time and pinned it: keep it. `verified: 'code'`:
   * its viewer trusted a Mac's changed key again once the person there compared the six digits and
   * allowed it; this key replaces the one kept.
   */
  z.object({
    deviceId: z.string().min(1),
    publicKey: z.string().regex(/^[\w-]{43}$/),
    type: z.literal('peer-identity'),
    verified: z.literal('code').optional(),
  }),
  z.object({
    sessions: z.array(
      z.object({
        id: z.string(),
        source: sourceSchema.optional(),
        startedAt: z.number(),
        viewerName: z.string(),
        /** The windows it streams on their own (fusion windows), by title. */
        windows: z.array(z.string()).optional(),
      }),
    ),
    type: z.literal('publishing'),
  }),
  z.object({ type: z.literal('local-network-denied') }),
  /** What the person pressed in a consent panel; no choice: it was closed. */
  z.object({
    choice: consentChoiceSchema.optional(),
    requestId: z.number().int(),
    type: z.literal('consent-answer'),
  }),
  /** LobeHub Remote asks to pair this device with another computer of the account. */
  z.object({ deviceId: z.string().min(1).max(128), type: z.literal('pair-start') }),
  /** LobeHub Remote's pair sheet was cancelled. */
  z.object({ sessionId: z.string().min(1).max(128), type: z.literal('pair-cancel') }),
  /**
   * Publishing lacks a permission, a viewer window asked for the system shortcuts without one, or
   * the permissions window's "Allow…" was pressed: guide the person at this Mac to it.
   */
  z.object({
    permission: z.enum(['accessibility', 'inputMonitoring', 'localNetwork', 'screen']),
    type: z.literal('permission-needed'),
  }),
  /** Another Mac allowed this device from now on: keep the credential it issued. */
  z.object({
    credential: z.string().min(1).max(128),
    deviceId: z.string().min(1),
    type: z.literal('viewer-credential'),
  }),
]);
export type HelperToApp = z.infer<typeof helperToAppSchema>;
/** What the helper can ask the app to guide the person at this Mac to. */
export type HelperPermission = Extract<HelperToApp, { type: 'permission-needed' }>['permission'];

export const parseHelperMessage = (value: unknown): HelperToApp | undefined => {
  const result = helperToAppSchema.safeParse(value);
  return result.success ? result.data : undefined;
};
