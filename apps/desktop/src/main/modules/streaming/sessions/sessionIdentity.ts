import {
  sdpFingerprint,
  type StreamIdentity,
  type StreamIdentityFields,
  streamIdentityOf,
  type StreamIdentityRole,
  withStreamIdentity,
} from '@lobechat/electron-client-ipc/streaming';

import { streamPairingCode, verifyStreamIdentity } from '../identity/crypto';
import type { PeerIdentities } from '../identity/peerIdentities';

/** What signs and pins the identities of this device's stream sessions. */
export interface StreamIdentityDeps {
  /** This device's id at the gateway; undefined before it signed in. */
  ownDeviceId: () => string | undefined;
  /**
   * The key this device signs with, for the pairing code when the peer's description comes first
   * (a viewer hears the offer before it answers); undefined when it has no identity.
   */
  ownPublicKey: () => string | undefined;
  peers: Pick<PeerIdentities, 'check' | 'pin' | 'upgrade'>;
  /** Signs this end's fields with the device identity; undefined when there is none to sign with. */
  sign: (fields: StreamIdentityFields) => StreamIdentity | undefined;
}

/**
 * What a session knows of its peer's identity:
 * - `verified`: it signed, with the key pinned for it (or the first key it ever signed with);
 * - `unsigned`: it never signed, an older client;
 * - `changed`: it signed with another key than the pinned one, or stopped signing.
 */
export type SessionIdentity =
  | { peerKey: string; status: 'verified' }
  | { status: 'unsigned' }
  | { peerKey?: string; status: 'changed' };

/** What the stream host and the viewer window are told. */
export interface HostSessionIdentity {
  /** The six digits both screens show, once both ends signed. */
  pairingCode?: string;
  status: SessionIdentity['status'];
}

interface SessionFacts {
  id: string;
  peer: string;
  role: StreamIdentityRole;
}

const otherRole = (role: StreamIdentityRole): StreamIdentityRole =>
  role === 'publisher' ? 'viewer' : 'publisher';

/**
 * This end's description payload, signed when it can be: the SDP has one fingerprint and this
 * device has an identity and an id. Returns the key it signed with, for the pairing code.
 */
export const signDescription = (
  deps: StreamIdentityDeps,
  session: SessionFacts,
  payload: { sdp: string; type: string },
): { ownKey?: string; payload: object } => {
  const fingerprint = sdpFingerprint(payload.sdp);
  const ownDeviceId = deps.ownDeviceId();
  if (!fingerprint || !ownDeviceId) return { payload };
  let identity: StreamIdentity | undefined;
  try {
    identity = deps.sign({
      fingerprint,
      ownDeviceId,
      peerDeviceId: session.peer,
      role: session.role,
      sessionId: session.id,
    });
  } catch {
    identity = undefined;
  }
  if (!identity) return { payload };
  return { ownKey: identity.publicKey, payload: withStreamIdentity(payload, identity) };
};

export type IncomingIdentity =
  | { identity: SessionIdentity; ok: true }
  | { ok: false; reason: 'identity_changed' | 'identity_invalid' };

/**
 * Checks the identity on a description the peer sent, against the pinned key and against what
 * earlier descriptions of the same session showed. A signature that does not verify, a key that
 * changes within a session and a session that stops signing never pass. A viewer pins a publisher
 * key met for the first time; a publisher pins a viewer's only once the person here allowed it (the
 * consent path), so a session nobody allowed leaves nothing behind.
 */
export const checkDescription = (
  deps: StreamIdentityDeps,
  session: SessionFacts,
  payload: unknown,
  previous: SessionIdentity | undefined,
): IncomingIdentity => {
  const identity = streamIdentityOf(payload);
  if (identity) {
    const sdp =
      typeof payload === 'object' && payload !== null && 'sdp' in payload ? payload.sdp : undefined;
    const fingerprint = typeof sdp === 'string' ? sdpFingerprint(sdp) : undefined;
    const ownDeviceId = deps.ownDeviceId();
    const valid =
      !!fingerprint &&
      !!ownDeviceId &&
      verifyStreamIdentity(
        {
          fingerprint,
          ownDeviceId: session.peer,
          peerDeviceId: ownDeviceId,
          role: otherRole(session.role),
          sessionId: session.id,
        },
        identity,
      );
    if (!valid) return { ok: false, reason: 'identity_invalid' };
    if (
      previous &&
      'peerKey' in previous &&
      previous.peerKey &&
      previous.peerKey !== identity.publicKey
    )
      return { ok: false, reason: 'identity_invalid' };
  } else if (previous && previous.status !== 'unsigned') {
    return { ok: false, reason: 'identity_changed' };
  }

  const check = deps.peers.check(session.peer, identity?.publicKey);
  switch (check.status) {
    case 'new': {
      if (session.role === 'viewer') deps.peers.pin(session.peer, identity!.publicKey);
      return { identity: { peerKey: identity!.publicKey, status: 'verified' }, ok: true };
    }
    case 'match': {
      return { identity: { peerKey: identity!.publicKey, status: 'verified' }, ok: true };
    }
    case 'unsigned': {
      return { identity: { status: 'unsigned' }, ok: true };
    }
    default: {
      return { identity: { peerKey: identity?.publicKey, status: 'changed' }, ok: true };
    }
  }
};

/** The identity as the host and the window see it, with the pairing code once both ends signed. */
export const hostIdentity = (
  session: SessionFacts,
  identity: SessionIdentity,
  ownKey: string | undefined,
): HostSessionIdentity => {
  const peerKey = 'peerKey' in identity ? identity.peerKey : undefined;
  if (!ownKey || !peerKey) return { status: identity.status };
  const [publisherKey, viewerKey] =
    session.role === 'publisher' ? [ownKey, peerKey] : [peerKey, ownKey];
  return {
    pairingCode: streamPairingCode({ publisherKey, sessionId: session.id, viewerKey }),
    status: identity.status,
  };
};
