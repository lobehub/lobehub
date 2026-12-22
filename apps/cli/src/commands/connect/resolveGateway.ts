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

/** Resolve one mode for the lifetime of this process, including restored workspace shares. */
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
  if (loop && (override || managedUrl))
    throw new Error(
      'Go gateway discovery needs an account and cannot be combined with --gateway or --managed',
    );
  // A ticket is issued after registration. Until then there is no gateway address to dial.
  const gateway = loop
    ? ({ endpoint: { source: 'server', url: serverUrl }, ok: true } as const)
    : managedUrl
      ? ({ endpoint: { source: 'override', url: managedUrl }, ok: true } as const)
      : await resolveCliDeviceGateway({ override, serverUrl });
  if (!gateway.ok) {
    const { detail, fix } = describeDeviceGatewayFailure(gateway, serverUrl);
    throw new Error(`${detail} ${fix}`);
  }
  const { endpoint } = gateway;
  const description = loop
    ? 'Go gateway (authenticated discovery)'
    : managedUrl
      ? `${redactUrlCredentials(endpoint.url)} (${MANAGED_GATEWAY_ENV})`
      : describeDeviceGateway(endpoint);
  if (!loop && !managedUrl && rememberGatewayOverride(serverUrl, endpoint))
    info(
      `Saved ${redactUrlCredentials(endpoint.url)} as the device gateway for ${deviceGatewayServerKey(serverUrl) ?? 'this server'}. Later runs use it ahead of the server's own address.`,
    );
  return { description, endpoint, loop };
};

/** Share capabilities across connections, but read refreshed credentials and mint a new ticket on every dial. */
export const createLoopGatewayOptions = ({
  externalOnly,
  getAuth,
  getFreshMainToken,
  loop,
}: {
  externalOnly?: boolean;
  getAuth: () => LoopDeviceCredential;
  getFreshMainToken: () => Promise<string | undefined>;
  loop: boolean;
}) => {
  const issueLoopTicket: IssueLoopDeviceTicket | undefined = loop
    ? async (id, workspace) => {
        if (getAuth().tokenType === 'jwt' && !(await getFreshMainToken()))
          throw new Error('No current account token for device ticket');
        return requestLoopTicket(getAuth(), { deviceId: id, kind: 'device' }, workspace);
      }
    : undefined;
  const localTools = loop && !externalOnly;
  return {
    issueLoopTicket,
    loopDirectoryV1: localTools,
    loopFileVersionV1: localTools,
    loopSkillV1: localTools,
    terminalRpc: localTools,
  };
};
