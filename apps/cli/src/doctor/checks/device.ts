import { GatewayClient } from '@lobechat/device-gateway-client';

import { CLI_USER_AGENT } from '../../constants/clientIdentity';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { readConnectRuntimes } from '../../daemon/connectStatus';
import { readStatus, removePid, removeStatus } from '../../daemon/manager';
import { describeDeviceGateway, describeDeviceGatewayFailure } from '../../device/gatewayEndpoint';
import { cliVersion } from '../../pkg';
import { resolveLocalDeviceId } from '../../utils/device';
import { probeCredential, probeDeviceGateway, probeDevices } from '../probes';
import { redactUrlCredentials, redactUrlsInMessage } from '../redact';
import type { CheckOutcome, DoctorCheck } from '../types';

/**
 * Is there a `lh connect` daemon on this machine, and is the state it left
 * behind still true?
 */
const daemon: DoctorCheck = {
  group: 'device',
  id: 'device.daemon',
  profiles: ['connect'],
  repair: (_ctx, result) => {
    // Only the leftover-files case is repairable. A daemon that is merely
    // reconnecting is still a live process: deleting its pid file would orphan
    // it where `connect stop` can never find it, and the next `connect` would
    // start a second one alongside it.
    if (result.evidence?.repairable !== 'stale-files')
      throw new Error('the daemon process is still running, so its pid file is not stale');

    const pid = result.evidence.stalePid;
    if (typeof pid !== 'number') throw new Error('the stale process identity was not recorded');
    removePid(pid);
    removeStatus(pid);
    return 'removed the stale daemon pid/status files';
  },
  run: async (): Promise<CheckOutcome> => {
    const { runtimes, unavailableScopes } = await readConnectRuntimes();
    const running = runtimes.filter((runtime) => runtime.pid);
    const runtime = running[0];
    const pid = runtime?.pid;
    const status = runtime ? runtime.status : readStatus();
    const service = runtimes.flatMap((item) => (item.service ? [item.service] : []));
    const label = runtime?.service ? `${runtime.manager}-level systemd service` : 'Daemon';
    const evidence = {
      connectionStatus: status?.connectionStatus,
      deviceId: status?.deviceId,
      gatewaySource: status?.gatewaySource,
      gatewayUrl: redactUrlCredentials(status?.gatewayUrl),
      goGatewayStatus: status?.goGateway?.connectionStatus,
      goGatewayUrl: redactUrlCredentials(status?.goGateway?.gatewayUrl),
      pid,
      runningVersion: status?.cliVersion,
      service,
      unavailableScopes,
    };

    if (running.length > 1)
      return {
        detail: 'Multiple managed connect processes are running.',
        evidence,
        fix: `Inspect '${CLI_PRIMARY_BIN} connect status' and stop the duplicate through its manager.`,
        status: 'warn',
      };

    if (!pid) {
      if (service.length || unavailableScopes.length)
        return {
          detail: service.length
            ? 'A connect service is installed, but no running process was reported.'
            : 'Connect service status could not be fully inspected.',
          evidence,
          fix: `Run '${CLI_PRIMARY_BIN} connect service status' before starting another connector.`,
          status: 'warn',
        };
      if (status)
        return {
          detail: 'A daemon status file is left over, but no daemon is running.',
          evidence: { ...evidence, repairable: 'stale-files', stalePid: status.pid },
          fix: `Run '${CLI_PRIMARY_BIN} connect --daemon', or re-run with --fix to clear the leftovers.`,
          status: 'warn',
        };

      return {
        detail: 'No connect daemon on this machine.',
        evidence,
        fix: `Run '${CLI_PRIMARY_BIN} connect --daemon' if this machine should be reachable as a device.`,
        status: 'warn',
      };
    }

    // A live process is not a connection: success needs the daemon's own report.
    if (!status?.connectionStatus)
      return {
        detail: `${label} ${pid} is running but has not reported a connection state.`,
        evidence,
        fix: `Check the daemon log: ${CLI_PRIMARY_BIN} connect logs`,
        status: 'warn',
      };

    if (status.connectionStatus !== 'connected')
      return {
        detail: `${label} ${pid} is running but its last known state is "${status.connectionStatus}".`,
        evidence,
        fix: `Check the daemon log: ${CLI_PRIMARY_BIN} connect logs`,
        status: 'warn',
      };

    // Connected on old code is the state an update leaves until the connector restarts.
    if (status.cliVersion !== cliVersion)
      return {
        detail: status.cliVersion
          ? `${label} ${pid} is connected but running CLI ${status.cliVersion}; installed CLI is ${cliVersion}.`
          : `${label} ${pid} is connected but did not report its CLI version; installed CLI is ${cliVersion}.`,
        evidence,
        fix: `After active tasks finish, run: ${runtime.restartCommand}`,
        status: 'warn',
      };

    // Runs of the Go engine still reach the device through the device gateway meanwhile.
    if (status.goGateway && status.goGateway.connectionStatus !== 'connected')
      return {
        detail: `${label} ${pid} is connected, but its Go gateway connection is "${status.goGateway.connectionStatus}".`,
        evidence,
        fix: `Check the daemon log: ${CLI_PRIMARY_BIN} connect logs`,
        status: 'warn',
      };

    const via = evidence.gatewayUrl
      ? ` via ${evidence.gatewayUrl}${evidence.gatewaySource ? ` (${evidence.gatewaySource})` : ''}`
      : '';
    return {
      detail: `${label} ${pid} connected as device ${status.deviceId ?? 'unknown'}${via}${status.goGateway ? ' and to the Go gateway' : ''}.`,
      evidence,
      status: 'ok',
    };
  },
  title: 'connect daemon',
};

/**
 * Can this machine authenticate to the device gateway at all — separating
 * "no address", "wrong URL", "rejected token" and "nothing answers", which all
 * present as a bare DEVICE_OFFLINE to whoever called the tool. The address is
 * resolved the way `lh connect` resolves it, against the credential's server.
 */
const gatewayHandshake: DoctorCheck = {
  dependsOn: ['credentials.validity', 'endpoints.resolution'],
  group: 'device',
  id: 'device.gateway',
  network: true,
  profiles: ['connect'],
  run: async (ctx): Promise<CheckOutcome> => {
    const credential = await probeCredential(ctx);
    if (!credential.token || !credential.userId)
      return {
        detail: 'No usable credential to authenticate the gateway with.',
        fix: `Run '${CLI_PRIMARY_BIN} login'.`,
        status: 'fail',
      };

    const serverUrl = redactUrlCredentials(credential.serverUrl);
    const gateway = await probeDeviceGateway(ctx, credential.serverUrl);
    if (!gateway.ok) {
      const { detail, fix } = describeDeviceGatewayFailure(gateway, credential.serverUrl);
      return { detail, evidence: { reason: gateway.reason, serverUrl }, fix, status: 'fail' };
    }

    const { source, url: gatewayUrl } = gateway.endpoint;
    // The URL is used verbatim to connect and redacted everywhere it is shown.
    const shownUrl = redactUrlCredentials(gatewayUrl);
    const shownGateway = describeDeviceGateway(gateway.endpoint);
    const evidence = {
      gatewaySource: source,
      gatewayUrl: shownUrl,
      serverUrl,
      tokenType: credential.tokenType,
    };

    const outcome = await new Promise<CheckOutcome>((resolve) => {
      const client = new GatewayClient({
        autoReconnect: false,
        clientVersion: cliVersion,
        gatewayUrl,
        serverUrl: credential.serverUrl,
        // A probe connection proves reachability and exits; it must never
        // advertise itself as able to serve tunnels.
        tunnel: false,
        token: credential.token!,
        tokenType: credential.tokenType,
        userAgent: CLI_USER_AGENT,
        userId: credential.userId!,
      });

      const settle = (result: CheckOutcome) => {
        clearTimeout(timer);
        client.disconnect();
        resolve(result);
      };

      const timer = setTimeout(
        () =>
          settle({
            detail: `${shownUrl} did not complete a handshake within ${ctx.options.timeoutMs}ms.`,
            evidence,
            fix: 'Check egress to the gateway host (WebSocket upgrades are what proxies drop first).',
            status: 'fail',
          }),
        ctx.options.timeoutMs,
      );

      // An EventEmitter throws on an unhandled `error`, and a socket failure
      // (DNS, refused, TLS) arrives there — not through `connect()`'s promise.
      // Without this listener a network problem crashes the whole report.
      client.on('error', (error: Error) =>
        settle({
          detail: `Could not reach ${shownUrl}: ${redactUrlsInMessage(error.message)}.`,
          evidence,
          fix: 'Check the gateway URL and this machine’s egress.',
          status: 'fail',
        }),
      );
      client.on('connected', () =>
        settle({ detail: `Authenticated to ${shownGateway}.`, evidence, status: 'ok' }),
      );
      client.on('auth_failed', (reason: string) =>
        settle({
          detail: `${shownGateway} rejected the credential: ${reason}.`,
          evidence,
          fix:
            source === 'server'
              ? `The gateway ${serverUrl} advertises does not trust its tokens — the server's DEVICE_GATEWAY_PUBLIC_URL likely points at another deployment.`
              : 'The gateway and the server must trust the same issuer — check the gateway URL matches this server.',
          status: 'fail',
        }),
      );
      client.on('auth_expired', () =>
        settle({
          detail: `${shownUrl} reports the credential expired.`,
          evidence,
          fix: `Run '${CLI_PRIMARY_BIN} login' again.`,
          status: 'fail',
        }),
      );
      client.on('disconnected', () =>
        settle({
          detail: `${shownUrl} closed the connection before it was established.`,
          evidence,
          fix: 'Usually a gateway URL that belongs to a different deployment than the server.',
          status: 'fail',
        }),
      );

      void client.connect().catch((error: unknown) =>
        settle({
          detail: `Could not reach ${shownUrl}: ${redactUrlsInMessage(error instanceof Error ? error.message : String(error))}.`,
          evidence,
          fix: 'Check the gateway URL and this machine’s egress.',
          status: 'fail',
        }),
      );
    });

    return outcome;
  },
  title: 'gateway handshake',
};

/** Whether the server agrees this machine is an online device right now. */
const registration: DoctorCheck = {
  dependsOn: ['server.identity'],
  group: 'device',
  id: 'device.registration',
  network: true,
  profiles: ['connect'],
  run: async (ctx): Promise<CheckOutcome> => {
    const devices = await probeDevices(ctx);
    const localDeviceId = resolveLocalDeviceId();
    const online = devices.filter((device) => device?.online);
    const evidence = {
      localDeviceId,
      online: online.map((device) => device.deviceId),
      total: devices.length,
    };

    if (!localDeviceId)
      return {
        detail: `${online.length} device(s) online for this account, but this machine is not one of them.`,
        evidence,
        fix: `Run '${CLI_PRIMARY_BIN} connect' here to make it reachable.`,
        status: online.length > 0 ? 'warn' : 'fail',
      };

    const local = devices.find((device) => device?.deviceId === localDeviceId);
    if (!local)
      return {
        detail: `This machine's device id ${localDeviceId} is not registered on the server.`,
        evidence,
        fix: `Reconnect with '${CLI_PRIMARY_BIN} connect'.`,
        status: 'fail',
      };

    if (!local.online)
      return {
        detail: `Device ${localDeviceId} is registered but offline.`,
        evidence,
        fix: `Reconnect with '${CLI_PRIMARY_BIN} connect'.`,
        status: 'fail',
      };

    return {
      detail: `Device ${localDeviceId} is online (${online.length} online in total).`,
      evidence,
      status: 'ok',
    };
  },
  title: 'device registration',
};

export const deviceChecks: readonly DoctorCheck[] = [daemon, gatewayHandshake, registration];
