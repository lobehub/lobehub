import {
  deviceGatewayServerKey,
  isLoopDeviceGateway,
  type IssueLoopDeviceTicket,
  type LoopDeviceCredential,
  requestLoopTicket,
} from '@lobechat/device-gateway-client';

import {
  describeDeviceGateway,
  describeDeviceGatewayFailure,
  rememberGatewayOverride,
  resolveCliDeviceGateway,
} from '../../device/gatewayEndpoint';
import { MANAGED_GATEWAY_ENV } from '../../device/managed';
import { redactUrlCredentials } from '../../doctor/redact';

/**
 * The device gateway this process connects to, for its lifetime and including restored workspace
 * shares, and whether it also connects to the Go gateway.
 */
export const resolveConnectGateway = async ({
  gatewayEngine,
  info,
  managedUrl,
  override,
  serverUrl,
}: {
  gatewayEngine?: string;
  info: (message: string) => void;
  managedUrl?: string;
  override?: string;
  serverUrl: string;
}) => {
  const engine = gatewayEngine ?? process.env.LOBEHUB_DEVICE_GATEWAY_ENGINE;
  const loop = !!engine && isLoopDeviceGateway(engine);
  if (loop && managedUrl)
    throw new Error(
      'The Go gateway needs an account and cannot be combined with --managed. Unset LOBEHUB_DEVICE_GATEWAY_ENGINE or remove --gateway-engine.',
    );
  const gateway = managedUrl
    ? ({ endpoint: { source: 'override', url: managedUrl }, ok: true } as const)
    : await resolveCliDeviceGateway({ override, serverUrl });
  if (!gateway.ok) {
    const { detail, fix } = describeDeviceGatewayFailure(gateway, serverUrl);
    throw new Error(`${detail} ${fix}`);
  }
  const { endpoint } = gateway;
  const description = managedUrl
    ? `${redactUrlCredentials(endpoint.url)} (${MANAGED_GATEWAY_ENV})`
    : describeDeviceGateway(endpoint);
  if (!managedUrl && rememberGatewayOverride(serverUrl, endpoint))
    info(
      `Saved ${redactUrlCredentials(endpoint.url)} as the device gateway for ${deviceGatewayServerKey(serverUrl) ?? 'this server'}. Later runs use it ahead of the server's own address.`,
    );
  return { description, endpoint, loop };
};

/** Share capabilities across connections, but read refreshed credentials and mint a new ticket on every dial. */
export const createLoopGatewayOptions = ({
  externalOnly,
  getAuth,
  getFreshAccountToken,
}: {
  externalOnly?: boolean;
  getAuth: () => LoopDeviceCredential;
  getFreshAccountToken: () => Promise<string | undefined>;
}) => {
  const issueLoopTicket: IssueLoopDeviceTicket = async (id, workspace) => {
    if (getAuth().tokenType === 'jwt' && !(await getFreshAccountToken()))
      throw new Error('No current account token for device ticket');
    return requestLoopTicket(getAuth(), { deviceId: id, kind: 'device' }, workspace);
  };
  const localTools = !externalOnly;
  return {
    issueLoopTicket,
    loopDirectoryV1: localTools,
    loopFileVersionV1: localTools,
    loopSkillV1: localTools,
    terminalRpc: localTools,
  };
};
