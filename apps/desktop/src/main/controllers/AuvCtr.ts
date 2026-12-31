import {
  attachCapturedImages,
  createSharpCaptureEncoder,
} from '@lobechat/device-control/computer-use';

import AuvService, {
  type AuvConnectionSnapshot,
  type AuvRunCommandParams,
  type AuvRunCommandResult,
} from '@/services/auvSrv';
import { loadSharp } from '@/utils/loadSharp';

import { ControllerModule, IpcMethod } from './index';
import LocalFileCtr from './LocalFileCtr';

/** Electron IPC seam for the main-process AUV runtime. */
export default class AuvCtr extends ControllerModule {
  static override readonly groupName = 'auv';

  private get service() {
    return this.app.getService(AuvService);
  }

  /**
   * Connects the Electron main process to AUV and returns its initial inventory.
   *
   * Triggering workflow:
   *
   * {@link IpcMethod}
   *   -> `auv.connect`
   *     -> {@link AuvCtr.connect}
   *
   * Upstream:
   * - Electron renderer IPC invocation of `auv.connect`
   *
   * Downstream:
   * - {@link AuvService.connect}
   */
  @IpcMethod()
  async connect(): Promise<AuvConnectionSnapshot> {
    return this.service.connect();
  }

  /**
   * Disconnects the Electron main process from AUV.
   *
   * Triggering workflow:
   *
   * {@link IpcMethod}
   *   -> `auv.disconnect`
   *     -> {@link AuvCtr.disconnect}
   *
   * Upstream:
   * - Electron renderer IPC invocation of `auv.disconnect`
   *
   * Downstream:
   * - {@link AuvService.disconnect}
   */
  @IpcMethod()
  async disconnect(): Promise<AuvConnectionSnapshot> {
    return this.service.disconnect();
  }

  /**
   * Returns the last serializable AUV connection snapshot.
   *
   * Triggering workflow:
   *
   * {@link IpcMethod}
   *   -> `auv.getStatus`
   *     -> {@link AuvCtr.getStatus}
   *
   * Upstream:
   * - Electron renderer IPC invocation of `auv.getStatus`
   *
   * Downstream:
   * - {@link AuvService.getSnapshot}
   */
  @IpcMethod()
  async getStatus(): Promise<AuvConnectionSnapshot> {
    return this.service.getSnapshot();
  }

  /**
   * Runs one typed AUV CLI command against the app-owned private daemon. A
   * capture comes back with its picture shrunk to a lossy WebP and uploaded,
   * for local and remote calls; the lossless original stays in AUV's run store.
   *
   * Triggering workflow:
   *
   * {@link IpcMethod}
   *   -> `auv.runCommand`
   *     -> {@link AuvCtr.runCommand}
   *
   * Upstream:
   * - `builtin-computer-use/runCommand` client executor
   * - {@link GatewayConnectionCtr}, for a call from the server
   *
   * Downstream:
   * - {@link AuvService.runCommand}
   * - {@link LocalFileCtr.readFile}, which uploads an image
   */
  @IpcMethod()
  async runCommand(params: AuvRunCommandParams): Promise<AuvRunCommandResult> {
    return attachCapturedImages(
      await this.service.runCommand(params),
      (path) => this.app.getController(LocalFileCtr).readFile({ path }),
      { encode: createSharpCaptureEncoder(loadSharp) },
    );
  }
}
