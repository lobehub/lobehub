// Fixture: ad-hoc once('SIGINT'/'SIGTERM') + manual abort cleanup in a Node script.
import { streamDeviceLogs } from './logs';

export async function tailDeviceLogs(deviceId: string): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();

  // alint-expect
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    await streamDeviceLogs(deviceId, controller.signal);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
