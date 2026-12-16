import { app } from 'electron';

import { openLoopbackViewer } from '@/modules/streaming/host/loopbackViewer';
import { openStreamViewer, serveStreamingOf } from '@/modules/streaming/sessions';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';

import { ControllerModule, IpcMethod } from './index';

export default class StreamingCtr extends ControllerModule {
  static override readonly groupName = 'streaming';

  /**
   * Development measurement entry: `LOBE_STREAM_LOOPBACK_UDID=<booted udid>` opens the loopback
   * viewer at startup, `LOBE_STREAM_PROBE=1` makes it tap repeatedly and log touch→picture latency.
   */
  afterAppReady() {
    // Before GatewayConnectionCtr connects (afterFirstFrame), so the first auth declares streaming.
    this.app.getService(GatewayConnectionService).setStreamingServer(serveStreamingOf);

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
    return openStreamViewer({
      ...params,
      buildRendererUrl: (path) => this.app.buildRendererUrl(path),
    });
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
