import type { ConnectorMetadata } from '@lobechat/types';

/** Do not silently switch to a different server protocol if an installed
 * transport or version is no longer supported. */
export function connectorMcpSettings(
  metadata: ConnectorMetadata | null | undefined,
  kind: 'stdio' | 'http',
) {
  const protocolVersion = metadata?.mcpProtocolVersion;
  const transport = metadata?.mcpTransport;
  if (
    (protocolVersion !== undefined &&
      protocolVersion !== '2026-07-28' &&
      protocolVersion !== 'legacy') ||
    (transport !== undefined &&
      (kind !== 'http' || (transport !== 'sse' && transport !== 'streamable'))) ||
    (transport === 'sse' && protocolVersion === '2026-07-28')
  )
    throw new Error('Incompatible MCP endpoint settings');
  return { ...(protocolVersion && { protocolVersion }), ...(transport && { transport }) };
}
