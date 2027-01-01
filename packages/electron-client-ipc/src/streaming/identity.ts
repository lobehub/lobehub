import { z } from 'zod';

/**
 * Device identity on a streaming session (the design: document/stream-identity-binding).
 *
 * Each end signs, with its Ed25519 device identity key, which session this is, which role it plays,
 * both device ids and the DTLS fingerprint of the SDP it sends. The peer checks the signature and
 * the key it pinned for that device, so neither the gateway nor a client posing as a device id can
 * swap the fingerprint (and with it the DTLS peer). libdatachannel already checks the certificate
 * against the SDP fingerprint, so signing the fingerprint is enough.
 *
 * Only the bytes to sign are defined here; signing, verifying and hashing are each engine's own.
 * The Swift helper and the Windows publisher build the same bytes from `__fixtures__/identity`.
 */

export const STREAM_IDENTITY_VERSION = 1;
export const STREAM_IDENTITY_CONTEXT = 'lobehub/stream-identity/v1';
export const STREAM_PAIRING_CONTEXT = 'lobehub/stream-identity/pairing/v1';

export type StreamIdentityRole = 'publisher' | 'viewer';

export interface StreamIdentityFields {
  /** This end's DTLS fingerprint, as {@link sdpFingerprint} reads it from the SDP it sends. */
  fingerprint: string;
  ownDeviceId: string;
  peerDeviceId: string;
  role: StreamIdentityRole;
  sessionId: string;
}

const line = (name: string, value: string) => {
  // One field per line: a value that held a newline could pass itself off as the next field.
  if (!value || /[\n\r]/.test(value)) throw new Error(`Invalid stream identity ${name}`);
  return value;
};

/** The UTF-8 text each end signs. */
export const streamIdentityMessage = (fields: StreamIdentityFields): string =>
  [
    STREAM_IDENTITY_CONTEXT,
    line('sessionId', fields.sessionId),
    fields.role === 'publisher' ? 'publisher' : 'viewer',
    line('ownDeviceId', fields.ownDeviceId),
    line('peerDeviceId', fields.peerDeviceId),
    line('fingerprint', fields.fingerprint),
  ].join('\n');

const FINGERPRINT_LINE = /^a=fingerprint:(\S+) (\S+)\s*$/i;
const HASHES = new Set(['sha-256', 'sha-384', 'sha-512']);
const HEX_PAIRS = /^[\dA-F]{2}(?::[\dA-F]{2})+$/;

/**
 * The DTLS fingerprint an SDP announces, as `<hash> <HEX:PAIRS>` with the hash name in lower case
 * and the value in upper case. Undefined when there is none, when two lines disagree (the peer could
 * present either), or when the hash is weaker than SHA-256.
 */
export const sdpFingerprint = (sdp: string): string | undefined => {
  let found: string | undefined;
  for (const raw of sdp.split(/\r?\n/)) {
    const match = FINGERPRINT_LINE.exec(raw.trim());
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const value = match[2].toUpperCase();
    if (!HASHES.has(hash) || !HEX_PAIRS.test(value)) return undefined;
    const fingerprint = `${hash} ${value}`;
    if (found !== undefined && found !== fingerprint) return undefined;
    found = fingerprint;
  }
  return found;
};

/**
 * The text both ends hash for the six digits they show when a viewer is allowed from now on: the
 * session and both keys, the publisher's first.
 */
export const streamPairingInput = (input: {
  publisherKey: string;
  sessionId: string;
  viewerKey: string;
}): string =>
  [
    STREAM_PAIRING_CONTEXT,
    line('sessionId', input.sessionId),
    line('publisherKey', input.publisherKey),
    line('viewerKey', input.viewerKey),
  ].join('\n');

const base64url = (bytes: number) =>
  z.string().regex(new RegExp(`^[\\w-]{${Math.ceil((bytes * 4) / 3)}}$`));

/** What an offer or answer carries next to `sdp` and `type`. */
export const streamIdentitySchema = z.object({
  /** Raw Ed25519 public key, base64url. */
  publicKey: base64url(32),
  /** Ed25519 signature of {@link streamIdentityMessage}, base64url. */
  sig: base64url(64),
  v: z.literal(STREAM_IDENTITY_VERSION),
});

export type StreamIdentity = z.infer<typeof streamIdentitySchema>;

export const withStreamIdentity = <T extends object>(payload: T, identity: StreamIdentity) => ({
  ...payload,
  identity,
});

/** The identity a description payload carries, or undefined when it has none it could use. */
export const streamIdentityOf = (payload: unknown): StreamIdentity | undefined => {
  if (typeof payload !== 'object' || payload === null || !('identity' in payload)) return undefined;
  const parsed = streamIdentitySchema.safeParse(payload.identity);
  return parsed.success ? parsed.data : undefined;
};
