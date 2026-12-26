import { app } from 'electron';

import { isAppRestarting } from '@/modules/streaming/daemon/quitIntent';
import { openLoopbackViewer } from '@/modules/streaming/host/loopbackViewer';
import { streamDaemonEnabled, StreamingRuntime } from '@/modules/streaming/sessions';
import { openLocalNetworkSettings } from '@/modules/streaming/sessions/localNetworkRecovery';
import { fitViewerWindow } from '@/modules/streaming/sessions/viewerWindow';
import { readFoldableModel } from '@/modules/streaming/sources/foldableModel';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';
import { setStreamingServer } from '@/services/gatewayDeviceSessions';
import { getIpcContext } from '@/utils/ipc';
import { relaunchApp } from '@/utils/relaunchApp';

import { ControllerModule, IpcMethod } from './index';

export default class StreamingCtr extends ControllerModule {
  static override readonly groupName = 'streaming';

  private runtime?: StreamingRuntime;

  private get streaming() {
    this.runtime ??= new StreamingRuntime(this.app);
    return this.runtime;
  }

  /**
   * Development measurement entry: `LOBE_STREAM_LOOPBACK_UDID=<booted udid>` opens the loopback
   * viewer at startup, `LOBE_STREAM_PROBE=1` makes it tap repeatedly and log touch→picture latency.
   */
  afterAppReady() {
    // Before GatewayConnectionCtr connects (afterFirstFrame), so the first auth declares streaming.
    setStreamingServer((client) =>
      this.streaming.serve(client, () =>
        this.app.getService(GatewayConnectionService)?.getStatus(),
      ),
    );
    // The daemon may hold a session for the app that just restarted: take it back right away,
    // not once the gateway connects.
    if (streamDaemonEnabled(this.app)) this.runtime ??= new StreamingRuntime(this.app);
    // An update or relaunch keeps the stream host daemon's sessions; any other quit ends them.
    app.on('before-quit', () => this.runtime?.prepareQuit(isAppRestarting()));

    const udid = process.env.LOBE_STREAM_LOOPBACK_UDID;
    if (app.isPackaged || !udid) return;
    void this.openLoopbackViewer({ probe: process.env.LOBE_STREAM_PROBE === '1', udid });
  }

  /**
   * Streams another device of this account over Device Gateway in a new viewer window; `udid`
   * picks one of its Simulators, otherwise its first booted one. `relayOnly` (DevDock) connects
   * through TURN only.
   */
  @IpcMethod()
  async openStreamViewer(params: {
    deviceId: string;
    deviceName?: string;
    relayOnly?: boolean;
    udid?: string;
  }): Promise<{ sessionId: string }> {
    return this.streaming.openViewer(params);
  }

  /**
   * Streams another Mac of this account, or this one without `deviceId`, into the calling page's
   * Portal; ends its previous one.
   */
  @IpcMethod()
  async openStreamPortal(params: {
    deviceId?: string;
    relayOnly?: boolean;
  }): Promise<{ sessionId: string }> {
    const sender = getIpcContext()?.sender;
    if (!sender) throw new Error('openStreamPortal needs a calling page');
    return this.streaming.openPortalViewer(sender, params.deviceId, params.relayOnly);
  }

  @IpcMethod()
  async closeStreamPortal(params: { sessionId: string }) {
    const sender = getIpcContext()?.sender;
    if (sender) this.streaming.closePortalViewer(sender, params.sessionId);
  }

  /** Fits the calling viewer window to a source of `width` × `height` below its toolbar. */
  @IpcMethod()
  async fitViewerWindow(params: { chromeHeight: number; height: number; width: number }) {
    const { chromeHeight, height, width } = params;
    const sender = getIpcContext()?.sender;
    if (!sender || !(width > 0) || !(height > 0) || !(chromeHeight >= 0)) return;
    fitViewerWindow(sender.id, { height, width }, chromeHeight);
  }

  /** The USDZ package the viewer draws a foldable Simulator with, from this Mac's Xcode. */
  @IpcMethod()
  async readFoldableModel(): Promise<Uint8Array | undefined> {
    return readFoldableModel();
  }

  /**
   * A process running when macOS first decided on Local Network access can stay refused after the
   * user allowed it; only a new process picks the decision up.
   */
  @IpcMethod()
  async restartApp() {
    relaunchApp(this.app, { restartStreamHost: true });
  }

  @IpcMethod()
  async openLocalNetworkSettings() {
    await openLocalNetworkSettings();
  }

  /** Viewer devices allowed to stream this Mac's desktop without asking, newest first. */
  @IpcMethod()
  async listUnattendedViewers(): Promise<
    Array<{ deviceId: string; grantedAt: number; name: string }>
  > {
    return this.streaming.unattendedViewers.list();
  }

  /** Withdraws unattended access: that viewer is asked again next time. */
  @IpcMethod()
  async revokeUnattendedViewer(params: { deviceId: string }): Promise<{ revoked: boolean }> {
    return { revoked: this.streaming.unattendedViewers.revoke(params.deviceId) };
  }

  /** M0 harness: stream a local Simulator to a viewer window over localhost. */
  @IpcMethod()
  async openLoopbackViewer(params: { probe?: boolean; udid: string }): Promise<void> {
    openLoopbackViewer({
      browsers: this.app.browserManager,
      keyboard: this.streaming.viewerKeyboard,
      probe: params.probe,
      udid: params.udid,
    });
  }
}
