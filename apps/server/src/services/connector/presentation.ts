import type { ConnectorAuthKind } from '@lobechat/types';

import type { DecryptedConnector } from '@/database/models/connector';
import type { DecryptedConnectorLink } from '@/database/models/connectorLink';
import type { LobeChatDatabase } from '@/database/type';
import { listSelectableComposioAccounts } from '@/database/utils/composioAccounts';
import { resolveUserDisplayMap } from '@/server/utils/connectorAttribution';

import { type ConnectorLinksContext, loadConnectorLinksMap } from './links';

type PresentedLink = Pick<
  DecryptedConnectorLink,
  'authorizedByAvatar' | 'authorizedByName' | 'createdAt' | 'id' | 'name' | 'profile' | 'status'
>;

/** The accounts of Composio connectors; one still waiting for its sign-in is not listed. */
const loadComposioLinks = async (
  connectors: DecryptedConnector[],
  db: LobeChatDatabase | undefined,
): Promise<Map<string, PresentedLink[]>> => {
  const accounts = new Map(
    connectors.map((connector) => [connector.id, listSelectableComposioAccounts(connector)]),
  );
  const authorizers = db
    ? await resolveUserDisplayMap(
        db,
        [...accounts.values()].flat().map((account) => account.ownerUserId),
      )
    : undefined;
  return new Map(
    [...accounts].map(([id, items]) => [
      id,
      items.map((account) => ({
        authorizedByAvatar: authorizers?.get(account.ownerUserId)?.avatar,
        authorizedByName: authorizers?.get(account.ownerUserId)?.name,
        createdAt: new Date(account.createdAt),
        id: account.linkId,
        name: account.name,
        profile: null,
        status: account.status === 'ACTIVE' ? 'connected' : 'error',
      })),
    ]),
  );
};

/** Only this allowlist crosses the API boundary; credentials stay server-side. */
export const loadConnectorPresentation = async (
  connectors: DecryptedConnector[],
  ctx: ConnectorLinksContext & { serverDB?: LobeChatDatabase },
) => {
  const linksMap: Map<string, PresentedLink[]> = await loadConnectorLinksMap(connectors, ctx);
  const composio = connectors.filter((connector) => !!connector.metadata?.composio);
  for (const [id, links] of await loadComposioLinks(composio, ctx.serverDB))
    linksMap.set(id, links);
  return new Map(
    connectors.map((connector) => {
      const links = linksMap.get(connector.id) ?? [];
      const authKind: ConnectorAuthKind =
        links.length || connector.metadata?.composio
          ? 'oauth2'
          : (connector.credentials?.type ?? (connector.oidcConfig ? 'oauth2' : 'none'));
      return [
        connector.id,
        {
          authKind,
          links: links.map((link) => ({
            id: link.id,
            name: link.name,
            status: link.status,
            profile: link.profile,
            authorizedByName: link.authorizedByName ?? null,
            authorizedByAvatar: link.authorizedByAvatar ?? null,
            createdAt: link.createdAt.toISOString(),
          })),
        },
      ];
    }),
  );
};
