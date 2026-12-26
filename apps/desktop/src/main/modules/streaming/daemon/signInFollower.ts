import type { DaemonGatewayConfig } from './protocol';

/** How long a dropped personal connection may take to be replaced before it counts as a sign-out. */
export const SIGN_OUT_GRACE_MS = 3000;

/** The personal gateway client, as far as the daemon follows its sign-in. */
export interface SignInSource {
  credentials: { gatewayUrl: string; serverUrl?: string; token: string; userId?: string };
  currentDeviceId: string;
  on: ((event: 'token_changed', listener: (token: string) => void) => unknown) &
    ((event: 'status_changed', listener: (status: string) => void) => unknown);
}

/**
 * Hands the personal connection's sign-in to the stream host daemon, and each token it takes. When
 * the client goes for good, the daemon is signed out only if the app's connection stays down: the
 * app also drops a client to replace it (an expired token, a reconnect), and the daemon's sessions
 * must not end for that.
 */
export const followSignIn = (
  client: SignInSource,
  deps: {
    /** The app's personal connection status, not this client's. */
    connectionStatus: () => string | undefined;
    setGateway: (config: DaemonGatewayConfig | undefined) => void;
  },
) => {
  const share = () => {
    const { gatewayUrl, serverUrl, token, userId } = client.credentials;
    if (serverUrl && userId)
      deps.setGateway({ deviceId: client.currentDeviceId, gatewayUrl, serverUrl, token, userId });
  };
  share();
  client.on('token_changed', share);
  client.on('status_changed', (status) => {
    if (status !== 'disconnected') return;
    setTimeout(() => {
      if (deps.connectionStatus() === 'disconnected') deps.setGateway(undefined);
    }, SIGN_OUT_GRACE_MS);
  });
};
