import { shouldConnectViaDevice } from '@lobechat/utils/mcpEndpoint';

/** The parts of a Market deployment option the install decision reads. */
export interface McpDeploymentOptionLike {
  connection?: {
    type?: string;
    url?: string;
  } | null;
}

export interface McpDeploymentChoice<T extends McpDeploymentOptionLike> {
  /**
   * A stdio package the Market also hosts: install connects to the Market's
   * cloud endpoint instead of spawning the package.
   */
  hasCloudEndpoint: boolean;
  /** The first option reached over HTTP. */
  httpOption?: T;
  /** The first option that runs a local process. */
  stdioOption?: T;
}

/**
 * Pick the deployment options a Market MCP install chooses between. The single
 * source of truth for `installMCPPlugin` and for the detail page deciding
 * whether the web app can install the server at all.
 */
export const pickMcpDeploymentOptions = <T extends McpDeploymentOptionLike>(
  deploymentOptions: T[] | null | undefined,
  haveCloudEndpoint?: unknown,
): McpDeploymentChoice<T> => {
  const options = Array.isArray(deploymentOptions) ? deploymentOptions : [];

  const httpOption =
    options.find((option) => option?.connection?.url && option.connection.type === 'http') ||
    options.find((option) => option?.connection?.url && !option.connection.type);

  const stdioOption = options.find(
    (option) =>
      option?.connection?.type === 'stdio' ||
      (!option?.connection?.type && !option?.connection?.url),
  );

  return { hasCloudEndpoint: !!stdioOption && !!haveCloudEndpoint, httpOption, stdioOption };
};

/**
 * Whether the web app can install this Market MCP server: the Market hosts it
 * (a cloud endpoint), or it publishes an HTTP endpoint the server connects to
 * itself. A pure stdio package runs only on the user's own computer (the
 * desktop app, or a device connected with `lh connect`).
 *
 * An HTTP endpoint follows the server's routing rule (`shouldConnectViaDevice`):
 * with a device gateway, a localhost / private-network address goes through the
 * user's device, so it counts as local-only; without one (a self-hosted server)
 * the server connects to it in-process, since it may share that LAN.
 */
export const canInstallMcpOnWeb = (
  deploymentOptions: McpDeploymentOptionLike[] | null | undefined,
  haveCloudEndpoint: unknown,
  { deviceGatewayConfigured }: { deviceGatewayConfigured: boolean },
): boolean => {
  const { hasCloudEndpoint, httpOption } = pickMcpDeploymentOptions(
    deploymentOptions,
    haveCloudEndpoint,
  );
  if (hasCloudEndpoint) return true;
  if (!httpOption?.connection?.url) return false;

  return !shouldConnectViaDevice(
    { type: 'http', url: httpOption.connection.url },
    { deviceGatewayConfigured },
  );
};
