import { createExecSocketBridge } from './bridge';

export async function runBridgeCommand(deviceId: string, socketPath: string): Promise<void> {
  const bridge = await createExecSocketBridge({ deviceId, socketPath });

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      void bridge.close().finally(resolve);
    };
    // alint-expect
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
