import type { GatewayClient } from '@lobechat/device-gateway-client';

import type { resolveToken } from '../../auth/resolveToken';
import {
  MANAGED_DEVICE_SECRET_ENV,
  type ManagedDeviceConfig,
  type ManagedDeviceToken,
  type ManagedTokenFatalError,
  ManagedTokenSession,
  readManagedDeviceConfig,
  readManagedTokenPrincipal,
} from '../../device/managed';
import { ManagedDisconnectWatchdog } from '../../device/managedDisconnectWatchdog';

interface ManagedFlagOptions {
  daemon?: boolean;
  deviceId?: string;
  gateway?: string;
  public?: boolean;
  token?: string;
  workspace?: string;
}

/**
 * Flags that pick an identity, credential or gateway, which the environment
 * owns in managed mode, plus `--daemon`: the platform supervises the agent in
 * the foreground and restarts it when it exits.
 */
export function getManagedFlagConflicts(options: ManagedFlagOptions): string[] {
  return [
    options.token && '--token',
    options.gateway && '--gateway',
    options.deviceId && '--device-id',
    options.workspace && '--workspace',
    options.public && '--public',
    options.daemon && '--daemon',
  ].filter((flag): flag is string => !!flag);
}

interface ManagedDeviceEvents {
  onFatal: (err: ManagedTokenFatalError) => void;
  onToken: (token: ManagedDeviceToken) => void;
}

export interface ManagedDeviceStart {
  auth: Awaited<ReturnType<typeof resolveToken>>;
  config: ManagedDeviceConfig;
  /** Assigned once the gateway client exists. */
  events: ManagedDeviceEvents;
  /** Optional CLI version requested by the server on the initial token exchange. */
  initialTargetCliVersion?: string;
  principal: ReturnType<typeof readManagedTokenPrincipal>;
  session: ManagedTokenSession;
}

/**
 * Read the managed device environment and get the first gateway token. Exits
 * with status 1 when the environment is incomplete or the server gives a final
 * answer (401 bad secret, 404 no managed devices); keeps retrying 5xx and
 * network failures.
 */
export async function startManagedDevice(logger: {
  debug: (msg: string) => void;
  error: (msg: string) => void;
  info: (msg: string) => void;
}): Promise<ManagedDeviceStart> {
  const read = readManagedDeviceConfig();
  if (!read.ok) {
    logger.error(read.message);
    process.exit(1);
    throw new Error('process.exit');
  }
  const { config } = read;
  // Keep the secret out of the environment that tool calls and agent runs
  // inherit. Processes of the same user can still read the environment this
  // process started with.
  delete process.env[MANAGED_DEVICE_SECRET_ENV];

  const events: ManagedDeviceEvents = {
    onFatal: () => {},
    onToken: () => {},
  };
  const session = new ManagedTokenSession({
    config,
    logger: {
      debug: logger.debug,
      warn: logger.info,
    },
    onFatal: (err) => events.onFatal(err),
    onToken: (token) => events.onToken(token),
  });

  try {
    const token = await session.start();
    const principal = readManagedTokenPrincipal(token.token);
    return {
      auth: {
        serverUrl: config.serverUrl,
        token: token.token,
        tokenType: 'jwt',
        userId: principal.userId ?? principal.workspaceId,
      },
      config,
      events,
      ...(token.targetCliVersion ? { initialTargetCliVersion: token.targetCliVersion } : {}),
      principal,
      session,
    };
  } catch (err) {
    session.stop();
    logger.error((err as Error).message);
    process.exit(1);
    throw new Error('process.exit', { cause: err });
  }
}

export interface ManagedConnectionLifecycle {
  armDisconnectWatchdog: () => void;
  exit: (message: string) => void;
  handleAuthFailed: (reason: string) => Promise<void>;
  onConnected: () => void;
  onDisconnected: () => void;
  stop: () => void;
}

export function createManagedConnectionLifecycle(options: {
  cleanup: () => void;
  client: GatewayClient;
  error: (msg: string) => void;
  info: (msg: string) => void;
  isBusy: () => boolean;
  session: ManagedTokenSession;
}): ManagedConnectionLifecycle {
  const { cleanup, client, error, info, isBusy, session } = options;

  // A scheduled refresh, auth handler, and disconnect watchdog can all decide
  // to exit; tear down and exit only once.
  let exiting = false;
  const exit = (message: string) => {
    if (exiting) return;
    exiting = true;
    error(message);
    cleanup();
    process.exit(1);
  };

  // One token refresh per rejected connection. A token the gateway rejects
  // right after it was issued will not get better by retrying, so exit and let
  // the platform restart the agent.
  let authRetried = false;

  // If the gateway connection stays down continuously while idle, exit so
  // `rc-kube` restarts a fresh agent instead of stranding a zombie Pod.
  const disconnectWatchdog = new ManagedDisconnectWatchdog({
    isBusy,
    logger: { info },
    onExit: (reason) => exit(reason),
  });

  const handleAuthFailed = async (reason: string) => {
    if (authRetried) {
      exit(`The gateway rejected the managed device token: ${reason}`);
      return;
    }
    authRetried = true;
    info(`Authentication failed (${reason}). Getting a new managed device token...`);
    try {
      await session.refreshNow();
      await client.reconnect();
    } catch (err) {
      exit((err as Error).message);
    }
  };

  return {
    armDisconnectWatchdog: () => disconnectWatchdog.markDisconnected(),
    exit,
    handleAuthFailed,
    onConnected: () => {
      authRetried = false;
      disconnectWatchdog.markConnected();
    },
    onDisconnected: () => disconnectWatchdog.markDisconnected(),
    stop: () => disconnectWatchdog.stop(),
  };
}
