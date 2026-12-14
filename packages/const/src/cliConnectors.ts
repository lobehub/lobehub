import type { ConnectorCategory } from './connectorCategory';
import { favicon } from './officialMcp/types';

/**
 * Apps connected through their vendor's CLI in the cloud sandbox rather than
 * through an MCP server (e.g. Feishu through `lark-cli`).
 *
 * Connecting one runs a vendor-specific device flow (scan a QR code, no
 * redirect URI) that leaves a personal, endpointless `user_connectors` row
 * with the same identifier. Identifiers here must not appear in the LobeHub,
 * Composio or official MCP catalogs, so the row is never mistaken for one of
 * theirs.
 */
export interface CliConnectorType {
  author: string;
  category: ConnectorCategory;
  description: string;
  icon: string;
  identifier: string;
  label: string;
}

export const CLI_CONNECTORS: CliConnectorType[] = [
  {
    author: 'Feishu',
    category: 'productivity',
    description: 'Read and edit Feishu Base, Docs, Sheets and Wiki as you',
    icon: favicon('feishu.cn'),
    identifier: 'feishu',
    label: 'Feishu',
  },
];

export const getCliConnectorById = (identifier: string) =>
  CLI_CONNECTORS.find((connector) => connector.identifier === identifier);

/**
 * Where the user's Feishu CLI connector stands:
 * - `none`: no row, or a row without a created app (start by creating one).
 * - `pending`: the app exists but the user has not authorized it yet.
 * - `connected`: authorized and usable.
 * - `expired`: Feishu refused the stored grant (status `error`); only
 *   authorizing again helps.
 */
export type FeishuCliConnectionState = 'connected' | 'expired' | 'none' | 'pending';

export const getFeishuCliConnectionState = (
  connector:
    { metadata?: Record<string, unknown> | null; status?: string | null } | null | undefined,
): FeishuCliConnectionState => {
  if (!connector) return 'none';
  if (connector.status === 'connected') return 'connected';
  const app = connector.metadata?.feishuCli as { appId?: unknown } | undefined;
  if (typeof app?.appId !== 'string' || !app.appId) return 'none';
  return connector.status === 'error' ? 'expired' : 'pending';
};
