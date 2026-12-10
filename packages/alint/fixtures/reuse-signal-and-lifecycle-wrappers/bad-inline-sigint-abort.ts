// Fixture: inline SIGINT/SIGTERM + AbortController + finally cleanup in a CLI command.
import { connectDeviceBridge } from './bridge';

export async function runDeviceBridgeCommand(deviceId: string): Promise<void> {
  const controller = new AbortController();
  const onSignal = () => {
    controller.abort();
  };

  // alint-expect
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    await connectDeviceBridge(deviceId, { signal: controller.signal });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}
