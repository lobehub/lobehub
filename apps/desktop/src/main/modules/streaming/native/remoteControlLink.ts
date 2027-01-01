import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { UnattendedViewer } from '../consent/unattendedViewers';
import type { PeerIdentityRecord } from '../identity/peerIdentities';
import { connectJson, type JsonLink } from './jsonSocket';
import type { AppToHelper, HelperGatewayConfig, HelperToApp } from './protocol';
import { REMOTE_CONTROL_PIPE } from './remoteControlService';
import { followSignIn, type SignInSource } from './signInFollower';
import { NativeHelperSupervisor, type NativeHelperSupervisorDeps } from './supervisor';

type PublisherLink = JsonLink<HelperToApp, AppToHelper>;

/** What the publisher must answer to `nonce`: HMAC-SHA256 of the nonce's hex text under the secret. */
export const challengeAnswer = (secretHex: string, nonce: string) =>
  createHmac('sha256', Buffer.from(secretHex, 'hex')).update(nonce).digest('hex');

/** What the app answers to the publisher's nonce: HMAC-SHA256 of "app:" + nonce under the secret. */
export const challengeProof = (secretHex: string, nonce: string) =>
  challengeAnswer(secretHex, `app:${nonce}`);

/**
 * A link to the Windows publisher, once both ends have proved they hold `secretHex` (the secret this
 * app gave the service at install): the app challenges first and sends nothing else before the
 * answer checks out, then proves the secret for the publisher's nonce in turn. Anyone else listening
 * on the pipe's name gets a nonce and a hang-up.
 */
export const connectRemoteControl = async (
  secretHex: string,
  options: {
    connect?: (pipe: string) => Promise<PublisherLink | undefined>;
    pipe?: string;
    timeoutMs?: number;
  } = {},
): Promise<PublisherLink | undefined> => {
  const pipe = options.pipe ?? REMOTE_CONTROL_PIPE;
  const link = await (options.connect ?? ((path) => connectJson<HelperToApp, AppToHelper>(path)))(
    pipe,
  );
  if (!link) return undefined;
  const nonce = randomBytes(32).toString('hex');
  const expected = Buffer.from(challengeAnswer(secretHex, nonce), 'hex');
  return new Promise((resolve) => {
    let settled = false;
    const settle = (verified: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!verified) link.close();
      resolve(verified ? link : undefined);
    };
    const timer = setTimeout(() => settle(false), options.timeoutMs ?? 3000);
    link.onMessage((message) => {
      if (settled) return;
      const reply = message as { mac?: unknown; nonce?: unknown; type?: unknown };
      const hex = (value: unknown): value is string =>
        typeof value === 'string' && /^[\da-f]{64}$/.test(value);
      const verified =
        reply.type === 'challenge-response' &&
        hex(reply.mac) &&
        hex(reply.nonce) &&
        timingSafeEqual(Buffer.from(reply.mac, 'hex'), expected);
      if (verified)
        link.send({
          mac: challengeProof(secretHex, reply.nonce as string),
          type: 'challenge-proof',
        });
      settle(verified);
    });
    link.onClose(() => settle(false));
    link.send({ nonce, type: 'challenge' });
  });
};

export interface WindowsRemoteControlDeps {
  appVersion: string;
  authorize: NativeHelperSupervisorDeps['authorize'];
  authorizePair?: NativeHelperSupervisorDeps['authorizePair'];
  connect?: (secretHex: string) => Promise<PublisherLink | undefined>;
  locale: () => string | undefined;
  log: (message: string) => void;
  /** The publisher pinned a viewer's key the first time it signed: keep it, unless one is kept. */
  onPeerIdentity: (deviceId: string, publicKey: string) => void;
  onPublishing: (sessions: PublishingSessionInfo[]) => void;
  /** The link came or went, its readiness changed, or the publisher speaks another protocol. */
  onStateChange?: () => void;
  /** The pinned keys of the other devices, which the publisher checks descriptions with. */
  peerIdentities: () => Record<string, PeerIdentityRecord>;
  /** LobeHub's own proxy for its gateway connection, which the publisher should use too. */
  proxy?: () => string | undefined;
  /** How long between attempts while the service is off or not installed. */
  retryDelayMs?: number;
  /** The secret saved when remote control was turned on; undefined before that. */
  secret: () => string | undefined;
  /** Signs the publisher's offers with this device's identity. */
  signStreamIdentity: NativeHelperSupervisorDeps['signStreamIdentity'];
  /** The unattended viewers allowed on this PC (hashes only). */
  viewers: () => Record<string, UnattendedViewer>;
}

/**
 * The app's side of the Windows remote control service: the same supervisor as the Mac helper's,
 * over the service's pipe. The service starts the publisher itself, so there is nothing to spawn;
 * the app proves the pipe, then feeds it the sign-in and the unattended viewers and answers its
 * consent requests.
 */
export const createWindowsRemoteControl = (deps: WindowsRemoteControlDeps) => {
  const supervisor: NativeHelperSupervisor = new NativeHelperSupervisor({
    appVersion: deps.appVersion,
    authorize: async (viewerDeviceId, viewerName, credential, identity, onCode, ended) => {
      const result = await deps.authorize(
        viewerDeviceId,
        viewerName,
        credential,
        identity,
        onCode,
        ended,
      );
      supervisor.setViewers(deps.viewers());
      return result;
    },
    authorizePair: async (viewerDeviceId, viewerName, identity, onCode, ended) => {
      const result = (await deps.authorizePair?.(
        viewerDeviceId,
        viewerName,
        identity,
        onCode,
        ended,
      )) ?? { granted: false };
      supervisor.setViewers(deps.viewers());
      supervisor.setPeerIdentities(deps.peerIdentities());
      return result;
    },
    checkHelperVersion: false,
    connect: async () => {
      const secret = deps.secret();
      if (!secret) return undefined;
      return (deps.connect ?? connectRemoteControl)(secret);
    },
    locale: deps.locale,
    log: deps.log,
    // Neither comes from Windows: no Local Network privacy, no permissions to grant.
    onLocalNetworkDenied: () => {},
    onPeerIdentity: deps.onPeerIdentity,
    onPermissionNeeded: () => {},
    onPublishing: deps.onPublishing,
    onStateChange: deps.onStateChange,
    // Windows viewers of other Windows PCs are not issued credentials (no native viewer there).
    onViewerCredential: () => {},
    retryDelayMs: deps.retryDelayMs ?? 5000,
    signStreamIdentity: deps.signStreamIdentity,
    spawn: () => {},
    spawnTimeoutMs: Number.POSITIVE_INFINITY,
  });
  supervisor.setViewers(deps.viewers());
  supervisor.setPeerIdentities(deps.peerIdentities());
  let signedIn: HelperGatewayConfig | undefined;
  return {
    /**
     * Who is signed in and where, for turning remote control on: the service accepts this account,
     * server and gateway alone.
     */
    account: () =>
      signedIn
        ? {
            gatewayUrl: signedIn.gatewayUrl,
            serverUrl: signedIn.serverUrl,
            userId: signedIn.userId,
          }
        : undefined,
    follow: (client: SignInSource, connectionStatus: () => string | undefined) =>
      followSignIn(client, {
        connectionStatus,
        setGateway: (config) => {
          signedIn = config;
          const proxy = deps.proxy?.();
          supervisor.setGateway(config && proxy ? { ...config, proxy } : config);
          deps.onStateChange?.();
        },
      }),
    peersChanged: () => supervisor.setPeerIdentities(deps.peerIdentities()),
    supervisor,
    viewersChanged: () => supervisor.setViewers(deps.viewers()),
  };
};

export type WindowsRemoteControl = ReturnType<typeof createWindowsRemoteControl>;
