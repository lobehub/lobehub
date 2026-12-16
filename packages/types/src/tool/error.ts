export const ToolErrorType = {
  PluginSettingsInvalid: 'PluginSettingsInvalid',
} as const;

export type IToolErrorType = (typeof ToolErrorType)[keyof typeof ToolErrorType];

/** Stable reasons carried in tRPC's `data.errorData.code`. */
export const ConnectorErrorCode = {
  /** A device-routed connector whose tools only the member who set it up can refresh. */
  DeviceOwnerOnly: 'DeviceOwnerOnly',
  /** A connector with no MCP server to list tools from (no URL and not stdio). */
  NoMcpEndpoint: 'NoMcpEndpoint',
  StdioDesktopOnly: 'StdioDesktopOnly',
} as const;
