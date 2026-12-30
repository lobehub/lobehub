import { runWithSignalAbort } from '../utils/signal';
import { connectDeviceBridge } from './bridge';

export async function runDeviceBridgeCommand(deviceId: string): Promise<void> {
  await runWithSignalAbort(async (signal) => {
    await connectDeviceBridge(deviceId, { signal });
  });
}
