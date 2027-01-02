import { existsSync } from 'node:fs';
import { release as osRelease } from 'node:os';

import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { UnattendedViewer } from '../consent/unattendedViewers';
import type { PeerIdentityRecord } from '../identity/peerIdentities';
import { connectJson, helperSocketPath, viewerSocketPath } from './jsonSocket';
import type { AppToHelper, HelperPermission, HelperToApp } from './protocol';
import { followSignIn, type SignInSource } from './signInFollower';
import { nativeHelperPath, nativeViewerAppPath, nativeViewerOpenArgs } from './spawnHelper';
import { NativeHelperSupervisor, type NativeHelperSupervisorDeps } from './supervisor';

/**
 * Streaming on a Mac goes through the native helper and viewer (apps/stream-mac) when the app has
 * them and the Mac runs macOS 14.2 or later (Darwin 23.2, what the helper is built for); a build
 * without them (a development one that did not build apps/stream-mac) keeps the Electron streaming.
 */
export const nativeStreamEnabled = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  helperExists: () => boolean = () => existsSync(nativeHelperPath(process.resourcesPath, env)),
  darwinRelease: string = osRelease(),
) => {
  if (platform !== 'darwin') return false;
  const [major = 0, minor = 0] = darwinRelease.split('.').map(Number);
  return (major > 23 || (major === 23 && minor >= 2)) && helperExists();
};

/** The streaming indicator shows the Electron and the native publisher's viewers together. */
export const mergePublishing = (
  electron: PublishingSessionInfo[],
  native: PublishingSessionInfo[],
) => [...electron, ...native].sort((a, b) => a.startedAt - b.startedAt);

export interface NativeStreamingDeps {
  appVersion: string;
  /** The app's desktop consent: the dialog, or a known unattended viewer. */
  authorize: NativeHelperSupervisorDeps['authorize'];
  /** The app's pairing consent, for a helper whose viewer only pairs. */
  authorizePair?: NativeHelperSupervisorDeps['authorizePair'];
  /** The app's Simulator consent, for a helper asking about this Mac's Simulators. */
  authorizeSimulator?: NativeHelperSupervisorDeps['authorizeSimulator'];
  env?: NodeJS.ProcessEnv;
  log: (message: string) => void;
  onLocalNetworkDenied: () => void;
  /** LobeHub Remote's pair sheet: start pairing with a computer, or cancel a pairing. */
  onPairCancel?: NativeHelperSupervisorDeps['onPairCancel'];
  onPairStart?: NativeHelperSupervisorDeps['onPairStart'];
  /**
   * The helper pinned a device's key the first time it signed: keep it, unless one is kept (or it
   * was trusted again after the digits were compared: `verified: 'code'`).
   */
  onPeerIdentity: (deviceId: string, publicKey: string, verified?: 'code') => void;
  onPermissionNeeded: (permission: HelperPermission) => void;
  onPublishing: (sessions: PublishingSessionInfo[]) => void;
  /** Runs `open` with these arguments. */
  openApp: (args: string[]) => void;
  /** The pinned keys of the other devices, which the helper checks descriptions with. */
  peerIdentities: () => Record<string, PeerIdentityRecord>;
  resourcesPath: string;
  /** Another Mac issued this device a credential for unattended access: keep it. */
  saveViewerCredential: (deviceId: string, credential: string) => void;
  /** Signs one end of a helper's stream session with this device's identity. */
  signStreamIdentity: NativeHelperSupervisorDeps['signStreamIdentity'];
  spawn: (binary: string, options: { socket: string; version: string }) => void;
  userDataDir: string;
  /** What other Macs issued this device for unattended access, by Mac. */
  viewerCredentials: () => Record<string, string>;
  /** The unattended viewers allowed on this Mac (hashes only). */
  viewers: () => Record<string, UnattendedViewer>;
}

/**
 * The app's side of the native streaming helper: the supervisor that finds or starts it, fed with
 * the app's consent and unattended viewers, and following the personal connection's sign-in.
 */
export const createNativeStreaming = (deps: NativeStreamingDeps) => {
  const socket = helperSocketPath(deps.userDataDir);
  const binary = nativeHelperPath(deps.resourcesPath, deps.env);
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
      // Allowing from now on issued a credential: the helper must know it when the app is away.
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
      // The credential and the key compared: the helper checks them when the app is away.
      supervisor.setViewers(deps.viewers());
      supervisor.setPeerIdentities(deps.peerIdentities());
      return result;
    },
    authorizeSimulator: deps.authorizeSimulator,
    connect: () => connectJson<HelperToApp, AppToHelper>(socket),
    log: deps.log,
    onLocalNetworkDenied: deps.onLocalNetworkDenied,
    onPairCancel: deps.onPairCancel,
    onPairStart: deps.onPairStart,
    onPermissionNeeded: deps.onPermissionNeeded,
    onPeerIdentity: deps.onPeerIdentity,
    onPublishing: deps.onPublishing,
    onViewerCredential: (deviceId, credential) => {
      deps.saveViewerCredential(deviceId, credential);
      supervisor.setViewerCredentials(deps.viewerCredentials());
    },
    signStreamIdentity: deps.signStreamIdentity,
    spawn: () => deps.spawn(binary, { socket, version: deps.appVersion }),
  });
  supervisor.setViewers(deps.viewers());
  supervisor.setPeerIdentities(deps.peerIdentities());
  supervisor.setViewerCredentials(deps.viewerCredentials());
  return {
    follow: (client: SignInSource, connectionStatus: () => string | undefined) =>
      followSignIn(client, {
        connectionStatus,
        setGateway: (config) => supervisor.setGateway(config),
      }),
    /**
     * Shows another Mac in its viewer app, which the helper makes for it (named for the Mac, in
     * ~/Applications/LobeHub Remote); without a helper yet, the template opens it directly.
     */
    openViewer: (params: {
      deviceId: string;
      deviceName?: string;
      relayOnly?: boolean;
      retrust?: boolean;
      udid?: string;
    }) => {
      const name = params.deviceName ?? params.deviceId;
      const asked = supervisor.openViewer({
        deviceId: params.deviceId,
        name,
        ...(params.relayOnly ? { relayOnly: true } : {}),
        ...(params.retrust ? { retrust: true } : {}),
        ...(params.udid ? { udid: params.udid } : {}),
      });
      if (asked) return { sessionId: `native:${params.deviceId}` };
      deps.openApp(
        nativeViewerOpenArgs({
          app: nativeViewerAppPath(deps.resourcesPath, deps.env),
          deviceId: params.deviceId,
          name,
          relayOnly: params.relayOnly,
          socket: viewerSocketPath(deps.userDataDir),
          udid: params.udid,
        }),
      );
      return { sessionId: `native:${params.deviceId}` };
    },
    /**
     * This device was issued a credential (a pairing, say): the helper's viewer apps present it,
     * so the computer it is for lets them in without asking.
     */
    credentialsChanged: () => supervisor.setViewerCredentials(deps.viewerCredentials()),
    /** How a pairing of this device goes: LobeHub Remote's pair sheet follows it. */
    pairStateChanged: (state: Parameters<NativeHelperSupervisor['pairStateChanged']>[0]) =>
      supervisor.pairStateChanged(state),
    /** A pinned key came, went or changed: the helper checks descriptions with the new set. */
    peersChanged: () => supervisor.setPeerIdentities(deps.peerIdentities()),
    supervisor,
    /** The unattended viewers changed (one allowed or revoked): the helper decides alone without the app. */
    viewersChanged: () => supervisor.setViewers(deps.viewers()),
  };
};

export type NativeStreaming = ReturnType<typeof createNativeStreaming>;
