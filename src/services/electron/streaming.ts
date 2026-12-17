import { ensureElectronIpc } from '@/utils/electron/ipc';

export interface UnattendedViewer {
  deviceId: string;
  /** Epoch ms of the "always allow" that granted it. */
  grantedAt: number;
  name: string;
}

/** Device streaming in the desktop app: viewer windows and this Mac's unattended viewers. */
class ElectronStreamingService {
  private get ipc() {
    return ensureElectronIpc();
  }

  /** Opens a viewer window streaming another Mac of this account. */
  openStreamViewer(params: { deviceId: string; deviceName?: string; udid?: string }) {
    return this.ipc.streaming.openStreamViewer(params);
  }

  /** Viewer devices allowed to stream this Mac's desktop without asking, newest first. */
  listUnattendedViewers(): Promise<UnattendedViewer[]> {
    return this.ipc.streaming.listUnattendedViewers();
  }

  revokeUnattendedViewer(deviceId: string) {
    return this.ipc.streaming.revokeUnattendedViewer({ deviceId });
  }
}

export const electronStreamingService = new ElectronStreamingService();
