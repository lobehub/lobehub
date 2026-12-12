import type { Meta } from './builtin';
import type { ToolManifest, ToolManifestType } from './manifest';
import type { LobeToolType } from './tool';

export type PluginManifestMap = Record<string, ToolManifest>;

export interface CustomPluginMetadata {
  avatar?: string;
  description?: string;
  name?: string;
}

/**
 * How an HTTP MCP server is reached: `auto` decides by its address (a
 * localhost / private-network URL from the user's device, any other from
 * wherever the call runs); `device` always connects from the user's device, for
 * addresses only their machine reaches (Tailscale, `.local`, intranet DNS).
 * Mirrors `McpConnectVia` in `@lobechat/utils/mcpEndpoint`, the routing rule.
 */
export type McpConnectVia = 'auto' | 'device';

export interface CustomPluginParams {
  apiMode?: 'openapi' | 'simple';
  avatar?: string;
  /**
   * Composio integration parameters
   */
  composio?: {
    appSlug: string;
    authConfigId: string;
    connectedAccountId: string;
    /**
     * The user entity that linked this connected account — passed as the Composio
     * `userId` at runtime so a workspace member runs the owner's connection.
     * Falls back to the row creator for rows written before this field existed.
     */
    linkedByUserId?: string;
    redirectUrl?: string;
    status: string;
  };
  description?: string;
  enableSettings?: boolean;
  /**
   * Set on the mock connectors Lobe Bench installs for an account from a
   * benchmark's mock service: the discovery URL the manifest was read from.
   * A run refreshes the plugin when its cases point at another URL and never
   * touches plugins without this marker.
   */
  lobeBench?: { url: string };
  manifestMode?: 'local' | 'url';
  manifestUrl?: string;
  /**
   * TODO: Temporary solution, needs major refactoring in the future
   */
  mcp?: {
    args?: string[];
    env?: Record<string, string>;
    command?: string;
    type: 'http' | 'stdio' | 'cloud';
    url?: string;
    cloudEndPoint?: string; // Cloud gateway endpoint for cloud type
    // Added authentication configuration support
    auth?: {
      type: 'none' | 'bearer' | 'oauth2';
      token?: string; // Bearer Token
      accessToken?: string; // OAuth2 Access Token
      clientId?: string; // OAuth2 client ID
      clientSecret?: string; // OAuth2 client secret
    };
    // Added headers configuration support
    headers?: Record<string, string>;
    /** HTTP only: where the server is reached from. Absent means `auto`. */
    connectVia?: McpConnectVia;
    /**
     * Connectors only: the device a server that runs on the user's device is
     * pinned to (`metadata.boundDeviceId`). Absent: picked automatically.
     */
    boundDeviceId?: string;
  };
  name?: string;
  useProxy?: boolean;
}

export interface LobeToolCustomPlugin {
  customParams?: CustomPluginParams;
  identifier: string;
  manifest?: ToolManifest;
  settings?: any;
  type: 'customPlugin';
}

export interface InstallPluginMeta extends Partial<Meta> {
  author?: string;
  createdAt?: string;
  homepage?: string;
  identifier: string;
  runtimeType?: ToolManifestType;
  type: LobeToolType;
}

export interface PluginInstallError {
  cause?: string;
  message: 'noManifest' | 'fetchError' | 'manifestInvalid' | 'urlError';
}

export interface PluginRequestPayload {
  apiName: string;
  arguments?: string;
  identifier: string;
  indexUrl?: string;
  manifest?: ToolManifest;
  type?: string;
}
