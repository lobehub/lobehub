import { GatewayClient, type GatewayClientLogger } from '@lobechat/device-gateway-client';

import { streamingCapabilities } from '../sessions/capabilities';
import { STREAM_HOST_CHANNEL } from './env';
import type { DaemonGatewayConfig } from './protocol';
import type { DaemonGateway } from './streamHostDaemon';

/**
 * The daemon's Device Gateway connection: the app's device, its own connection id, the
 * `stream-host` channel and nothing but streaming. Its token comes from the app; a rejected one
 * waits for the app's next token instead of retrying.
 */
export const createDaemonGateway = (
  config: DaemonGatewayConfig,
  options: {
    connectionId: string;
    logger: GatewayClientLogger;
    onReplaced: () => void;
    userAgent: string;
  },
  createClient: (options: ConstructorParameters<typeof GatewayClient>[0]) => GatewayClient = (
    clientOptions,
  ) => new GatewayClient(clientOptions),
): DaemonGateway => {
  let token = config.token;
  const client = createClient({
    channel: STREAM_HOST_CHANNEL,
    connectionId: options.connectionId,
    deviceId: config.deviceId,
    gatewayUrl: config.gatewayUrl,
    getToken: () => token,
    logger: options.logger,
    serverUrl: config.serverUrl,
    token,
    // Never expose local ports from the daemon: it only publishes the screen.
    tunnel: false,
    userAgent: options.userAgent,
    userId: config.userId,
  });
  client.setCapabilities(streamingCapabilities());
  client.on('replaced', options.onReplaced);
  void client.connect();
  return {
    close: () => {
      void client.disconnect();
    },
    get connected() {
      return client.connectionStatus === 'connected';
    },
    onReadyChange: (listener) =>
      client.on('status_changed', (status) => listener(status === 'connected')),
    onStreamSignal: (listener) => client.on('stream_signal', listener),
    sendStreamSignal: (signal) => client.sendStreamSignal(signal),
    updateToken: (next) => {
      token = next;
      client.updateToken(next);
      // A rejected token stopped the client for good; the app's new one starts it again.
      if (client.connectionStatus === 'disconnected') void client.reconnect();
    },
  };
};
