import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';

import {
  ConnectorModel,
  queryComposioAccountHoldersEverywhere,
} from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { getComposioClient, isComposioClientAvailable } from '@/libs/composio';

import { type ComposioToolInput, upsertComposioConnector } from './upsertConnection';

const log = debug('lobe-server:composio:completion');

export interface ComposioCompletionResult {
  /** The Composio connected account the ingress named. */
  accountId: string;
  /** Connector rows whose `metadata.composio` this call rewrote. */
  rowsSynced: number;
  /** Whether the remote account existed, and its status after the look-up. */
  remoteFound: boolean;
  status: string;
  skipped?: 'no-connector-row' | 'not-configured';
}

const normalizeRemoteStatus = (value: unknown): string =>
  typeof value === 'string' ? value.toUpperCase() : 'UNKNOWN';

/**
 * Reads the remote state of one connected account.
 *
 * The only authority on whether a connection is usable: callback query
 * parameters, and a connector row's own metadata, are both client-writable, so
 * every completion path re-reads the account here instead of trusting either.
 * A deleted or unreachable account throws — the caller leaves the row alone
 * rather than rewriting PENDING into another terminal state on a guess.
 */
export const readRemoteComposioAccount = async (
  accountId: string,
): Promise<{ accountId: string; status: string } | undefined> => {
  const account = await (getComposioClient().connectedAccounts as any).get(accountId);
  if (!account) return undefined;

  return { accountId, status: normalizeRemoteStatus(account.status) };
};

/** The toolkit's tool listing, as the runtime manifest expects it. */
const listToolkitTools = async (appSlug: string): Promise<ComposioToolInput[] | undefined> => {
  try {
    const response = await (getComposioClient().tools as any).getRawComposioTools({
      toolkits: [appSlug],
    });
    const items = response?.items || response || [];
    if (!Array.isArray(items)) return undefined;

    return items
      .map((tool: any) => ({
        description: tool.description || '',
        inputSchema: tool.inputParameters || tool.inputSchema || { properties: {}, type: 'object' },
        name: tool.slug || tool.name || '',
      }))
      .filter((tool) => !!tool.name);
  } catch (error) {
    // Tools are a derived projection: losing them must not lose the status.
    log('tool listing failed for %s: %O', appSlug, error);
    return undefined;
  }
};

/**
 * Writes the authoritative completion of a Composio authorization into the
 * connector rows that name this account.
 *
 * Use when:
 * - Composio lands the user back on `/api/composio/oauth/callback`, or
 * - a Composio webhook reports the account's state changed, or
 * - a reconcile sweep found a row no ingress ever reached
 *
 * Expects:
 * - `accountId` is the Composio connected account id (`ca_…`), as stored at link
 *   time in `metadata.composio.connectedAccountId`; there is no caller session,
 *   so rows are matched by that id alone (any user, any workspace)
 * - the remote account is read live; nothing in the request is trusted
 *
 * Returns:
 * - the rows rewritten, so a caller without a session can log/assert that a
 *   delivery actually landed. Idempotent: re-running with the same remote status
 *   writes the same values, and a non-empty tool listing replaces the tool set
 *   instead of merging into it.
 */
export const completeComposioConnection = async (
  db: LobeChatDatabase,
  accountId: string,
): Promise<ComposioCompletionResult> => {
  if (!isComposioClientAvailable()) {
    return {
      accountId,
      remoteFound: false,
      rowsSynced: 0,
      skipped: 'not-configured',
      status: 'UNKNOWN',
    };
  }

  const holders = await queryComposioAccountHoldersEverywhere(db, accountId);
  if (holders.length === 0) {
    return {
      accountId,
      remoteFound: false,
      rowsSynced: 0,
      skipped: 'no-connector-row',
      status: 'UNKNOWN',
    };
  }

  const remote = await readRemoteComposioAccount(accountId);
  if (!remote) {
    return { accountId, remoteFound: false, rowsSynced: 0, status: 'UNKNOWN' };
  }

  let rowsSynced = 0;
  for (const row of holders) {
    const composio = row.metadata?.composio;
    if (!composio) continue;

    const tools = remote.status === 'ACTIVE' ? await listToolkitTools(composio.appSlug) : undefined;

    // Same write path as the client-driven refresh (`updateComposioPlugin`), so
    // an out-of-band completion lands in the identical row shape. An empty
    // listing is not treated as authoritative: a transient provider hiccup must
    // not wipe a working tool set.
    await upsertComposioConnector(
      new ConnectorModel(db, row.userId, row.workspaceId ?? undefined),
      new ConnectorToolModel(db, row.userId, row.workspaceId ?? undefined),
      {
        agentId: row.agentId ?? undefined,
        composio: { ...composio, status: remote.status },
        existing: { id: row.id },
        identifier: row.identifier,
        label: row.name || composio.appSlug,
        replaceTools: !!tools?.length,
        tools,
      },
    );
    rowsSynced += 1;
  }

  log('completed %s: remote=%s rows=%d/%d', accountId, remote.status, rowsSynced, holders.length);

  return { accountId, remoteFound: true, rowsSynced, status: remote.status };
};
