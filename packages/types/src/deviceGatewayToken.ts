/**
 * `purpose` claims of tokens that only the device gateway accepts. They are
 * signed with the same key as access tokens, so every LobeHub server login
 * verifier must reject them.
 */

/** A managed cloud device's connect token. */
export const MANAGED_DEVICE_JWT_PURPOSE = 'managed-device';

/** A workspace device's connect token. */
export const WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE = 'workspace-device-connect';

/** The one-shot entry ticket of a tunnel link. */
export const TUNNEL_ACCESS_JWT_PURPOSE = 'tunnel-access';

/**
 * A caller's short-lived ticket to open one exec session on one device,
 * bound to `device_id` and minted only after the server checked the caller
 * may operate that device.
 */
export const DEVICE_EXEC_JWT_PURPOSE = 'device-exec';

/**
 * A colleague's short-lived ticket to watch or control the screen of one
 * device its owner let them into. The gateway lets the holder into the owner's
 * connections for that one stream only.
 */
export const DEVICE_STREAM_JWT_PURPOSE = 'device-stream';
