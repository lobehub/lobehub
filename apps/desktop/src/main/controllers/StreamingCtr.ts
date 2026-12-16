import { app } from 'electron';

import { openLoopbackViewer } from '@/modules/streaming/host/loopbackViewer';
import { StreamingRuntime } from '@/modules/streaming/sessions';
import { setStreamingServer } from '@/services/gatewayDeviceSessions';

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
    setStreamingServer((client) => this.streaming.serve(client));

    const udid = process.env.LOBE_STREAM_LOOPBACK_UDID;
    if (app.isPackaged || !udid) return;
    void this.openLoopbackViewer({ probe: process.env.LOBE_STREAM_PROBE === '1', udid });
  }

  /**
   * Streams another device of this account over Device Gateway in a new viewer window; `udid`
   * picks one of its Simulators, otherwise its first booted one.
   */
  @IpcMethod()
  async openStreamViewer(params: {
    deviceId: string;
    deviceName?: string;
    udid?: string;
  }): Promise<{ sessionId: string }> {
    return this.streaming.openViewer(params);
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
    await openLoopbackViewer({
      buildRendererUrl: (path) => this.app.buildRendererUrl(path),
      probe: params.probe,
      udid: params.udid,
    });
  }
}
