import { app } from 'electron';

import { openLoopbackViewer } from '@/modules/streaming/host/loopbackViewer';

import { ControllerModule, IpcMethod } from './index';

export default class StreamingCtr extends ControllerModule {
  static override readonly groupName = 'streaming';

  /**
   * Development measurement entry: `LOBE_STREAM_LOOPBACK_UDID=<booted udid>` opens the loopback
   * viewer at startup, `LOBE_STREAM_PROBE=1` makes it tap repeatedly and log touch→picture latency.
   */
  afterAppReady() {
    const udid = process.env.LOBE_STREAM_LOOPBACK_UDID;
    if (app.isPackaged || !udid) return;
    void this.openLoopbackViewer({ probe: process.env.LOBE_STREAM_PROBE === '1', udid });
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
