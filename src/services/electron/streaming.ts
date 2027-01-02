import { ensureElectronIpc } from '@/utils/electron/ipc';

export interface UnattendedViewer {
  deviceId: string;
  /** Epoch ms of the "always allow" that granted it. */
  grantedAt: number;
  name: string;
}

/** Windows remote control: whether this PC supports it, and its service. */
export interface RemoteControlStatus {
  /** The signed-in Windows user can say Yes to UAC (otherwise an administrator's password). */
  admin: boolean;
  /** LobeHub reaches the service's publisher and it is signed in. */
  connected: boolean;
  /**
   * Why a running service does not stream for this account: it was turned on for another account
   * (turning it off and on again fixes that), another Windows user is at the PC, or it waits for
   * the publisher this LobeHub brought.
   */
  issue?: 'otherAccount' | 'otherUser' | 'outdated';
  /** A stopped service for this account starts again without a UAC prompt, so without the dialog. */
  startsWithoutPrompt: boolean;
  state: 'missing' | 'running' | 'stopped' | 'unknown';
  /** Windows: everywhere else this is false and nothing shows. */
  supported: boolean;
}

export type EnableRemoteControlResult =
  { ok: true } | { ok: false; reason: 'denied' | 'failed' | 'not_signed_in' | 'unsupported' };

/** Device streaming in the desktop app: viewer windows and this Mac's unattended viewers. */
class ElectronStreamingService {
  private get ipc() {
    return ensureElectronIpc();
  }

  /** Opens a viewer window streaming another Mac of this account. */
  openStreamViewer(params: {
    deviceId: string;
    deviceName?: string;
    /** Connect through TURN only (DevDock). */
    relayOnly?: boolean;
    /** Compare digits with the streamed Mac and trust its changed identity key. */
    retrust?: boolean;
    udid?: string;
  }) {
    return this.ipc.streaming.openStreamViewer(params);
  }

  /** Streams another Mac of this account, or this one without `deviceId`, into this page's Portal. */
  openStreamPortal(params: {
    deviceId?: string;
    relayOnly?: boolean;
  }): Promise<{ sessionId: string }> {
    return this.ipc.streaming.openStreamPortal(params);
  }

  closeStreamPortal(sessionId: string) {
    return this.ipc.streaming.closeStreamPortal({ sessionId });
  }

  /** Fits the calling viewer window to a source of `width` × `height` below its toolbar. */
  fitViewerWindow(params: { chromeHeight: number; height: number; width: number }) {
    return this.ipc.streaming.fitViewerWindow(params);
  }

  /** The USDZ package of a foldable iPhone from this Mac's Xcode, if it has one. */
  readFoldableModel(): Promise<Uint8Array | undefined> {
    return this.ipc.streaming.readFoldableModel();
  }

  restartApp() {
    return this.ipc.streaming.restartApp();
  }

  /** Whether this desktop build ships LobeHub Remote, the native app of this account's computers (macOS). */
  getRemoteAppStatus(): Promise<{ available: boolean }> {
    return this.ipc.streaming.getRemoteAppStatus();
  }

  /** Opens LobeHub Remote; false where this build does not ship it. */
  openRemoteApp(): Promise<boolean> {
    return this.ipc.streaming.openRemoteApp();
  }

  openLocalNetworkSettings() {
    return this.ipc.streaming.openLocalNetworkSettings();
  }

  /**
   * Guides to the permission this Mac needs to send ⌘Tab and ⌘Space to the stream; `restart` when
   * both are allowed and LobeHub has to restart for them to count.
   */
  openSystemKeysSettings(): Promise<'guided' | 'restart'> {
    return this.ipc.streaming.openSystemKeysSettings();
  }

  /** The native helper's window of what streaming needs on this Mac; false where none runs. */
  openHostPermissions(locale: string): Promise<boolean> {
    return this.ipc.streaming.openStreamHostPermissions({ locale });
  }

  /** Viewer devices allowed to stream this Mac's desktop without asking, newest first. */
  listUnattendedViewers(): Promise<UnattendedViewer[]> {
    return this.ipc.streaming.listUnattendedViewers();
  }

  revokeUnattendedViewer(deviceId: string) {
    return this.ipc.streaming.revokeUnattendedViewer({ deviceId });
  }

  /** `viewers`: devices that may view this computer unattended; `hosts`: computers this one may. */
  getPairingStatus(): Promise<{ hosts: string[]; viewers: string[] }> {
    return this.ipc.streaming.getPairingStatus();
  }

  /** Pairs this device with `deviceId`; the steps arrive as `streamPairingChanged`. */
  pairDevice(deviceId: string): Promise<{ sessionId: string }> {
    return this.ipc.streaming.pairDevice({ deviceId });
  }

  /** Asks `deviceId` to pair with this computer; the steps arrive as `streamPairingChanged`. */
  invitePairing(deviceId: string): Promise<{ sessionId: string }> {
    return this.ipc.streaming.invitePairing({ deviceId });
  }

  answerPairing(requestId: number, choice: 'allow' | 'deny') {
    return this.ipc.streaming.answerPairing({ choice, requestId });
  }

  cancelPairing(sessionId: string) {
    return this.ipc.streaming.cancelPairing({ sessionId });
  }

  getSimulatorTrust(): Promise<boolean> {
    return this.ipc.streaming.getSimulatorTrust();
  }

  setSimulatorTrust(enabled: boolean) {
    return this.ipc.streaming.setSimulatorTrust({ enabled });
  }

  getRemoteControlStatus(): Promise<RemoteControlStatus> {
    return this.ipc.streaming.getRemoteControlStatus();
  }

  /** Starts the service again, or installs it through one Windows UAC prompt. */
  enableRemoteControl(): Promise<EnableRemoteControlResult> {
    return this.ipc.streaming.enableRemoteControl();
  }

  /** Turns the service off; no UAC prompt. */
  disableRemoteControl(): Promise<{ state: RemoteControlStatus['state'] }> {
    return this.ipc.streaming.disableRemoteControl();
  }
}

export const electronStreamingService = new ElectronStreamingService();
