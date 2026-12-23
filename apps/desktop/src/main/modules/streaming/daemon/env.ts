/** The app's user data folder, where the daemon keeps its socket, pid, log and connection id. */
export const STREAM_DAEMON_USER_DATA_ENV = 'LOBEHUB_STREAM_DAEMON_USER_DATA';

/** The app version that started the daemon; the app retires a daemon of another version. */
export const STREAM_DAEMON_VERSION_ENV = 'LOBEHUB_STREAM_DAEMON_VERSION';

/** The Device Gateway channel of the daemon's connection (see the gateway's `STREAM_HOST_CHANNEL`). */
export const STREAM_HOST_CHANNEL = 'stream-host';
