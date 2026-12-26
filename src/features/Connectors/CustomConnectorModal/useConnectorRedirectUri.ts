import { useClientDataSWR } from '@/libs/swr';
import { lambdaClient } from '@/libs/trpc/client';
import { acceptsConnectorCallbackUrl } from '@/utils/connectorOAuth';

interface ConnectorRedirectUriParams {
  connectorId?: string;
  enabled: boolean;
  /** A legacy plugin becomes a connector: its client is registered with the address at APP_URL. */
  legacy?: boolean;
}

/**
 * The redirect URI to register with an OAuth app of the user's own: the one
 * `connectorId` keeps using, or the one a new connector gets. Save it with the
 * client ID they enter, so authorizing sends what they registered.
 */
export const useConnectorRedirectUri = ({
  connectorId,
  enabled,
  legacy = false,
}: ConnectorRedirectUriParams): string | undefined => {
  const { data } = useClientDataSWR(
    enabled ? ['connectorRedirectUri', connectorId, legacy] : null,
    async () => {
      const { redirectUri } = await lambdaClient.connector.getRedirectUri.query({
        acceptsCallbackUrl: !legacy && (await acceptsConnectorCallbackUrl()),
        id: connectorId,
      });
      return redirectUri;
    },
  );
  return data;
};
