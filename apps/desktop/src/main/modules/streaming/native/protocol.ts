import { z } from 'zod';

// The local link between LobeHub's main process and the native streaming helper
// (apps/stream-mac, StreamHelper): newline-delimited JSON over a unix socket in userData. The
// process model is the one approved for the stream host daemon: the app starts the helper detached,
// keeps it fed with the sign-in and the unattended viewers, answers its consent requests, and on
// quit says whether it is coming back. Swift mirrors these shapes; both sides test the fixtures in
// __fixtures__/helper-protocol.

/** Bumped whenever a message changes shape; an app and a helper that disagree do not talk. */
export const NATIVE_HELPER_PROTOCOL = 1;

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
});

const sourceSchema = z.union([
  z.object({ kind: z.literal('display') }),
  z.object({ kind: z.enum(['android', 'simulator', 'window']), name: z.string() }),
]);

const hex32 = z.string().regex(/^[\da-f]{64}$/);

/** App → helper. */
export const appToHelperSchema = z.discriminatedUnion('type', [
  z.object({
    appVersion: z.string(),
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
  /** Show another Mac: the helper makes (or refreshes) its viewer app and opens it. */
  z.object({
    deviceId: z.string().min(1),
    name: z.string(),
    relayOnly: z.boolean().optional(),
    type: z.literal('open-viewer'),
    /** One of its Simulators to show first. */
    udid: z.string().min(1).max(64).optional(),
  }),
  /** Show the permissions window, in LobeHub's language (`zh-CN`, `en-US`…). */
  z.object({ locale: z.string().max(35).optional(), type: z.literal('show-permissions') }),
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
    helperVersion: z.string(),
    pid: z.number().int(),
    protocol: z.number().int(),
    type: z.literal('welcome'),
  }),
  /** Whether the helper's own gateway connection is up, i.e. stream opens can reach it. */
  z.object({ ready: z.boolean(), type: z.literal('gateway-status') }),
  z.object({
    credential: z.string().optional(),
    requestId: z.number().int(),
    type: z.literal('consent-request'),
    viewerDeviceId: z.string(),
    viewerName: z.string(),
  }),
  z.object({
    sessions: z.array(
      z.object({
        /** Someone else watching on a grant this Mac's owner gave, and what it allows. */
        guest: z.enum(['control', 'view']).optional(),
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
