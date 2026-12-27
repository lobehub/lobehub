import type { LobeToolManifest } from '@lobechat/context-engine';
import {
  injectConnectorLinkParam,
  isConnectorLinkParam,
  resolveConnectorLinkParam,
} from '@lobechat/mecha/connectorLinks';
import type { LobehubSkillAccount } from '@lobechat/types';
import type { AuthorizeResponse, MarketSDK, OAuthConnection } from '@lobehub/market-sdk';

import {
  ConnectorLinkSelectionError,
  selectConnectorLink,
} from '@/server/services/connector/linkSelection';

/**
 * Several accounts of one provider on Market.
 *
 * The pinned SDK does not know them yet, so every request about them is made
 * here. A Market from before them ignores what it does not know and acts on the
 * provider's only connection, so {@link supportsSeveralAccounts} has to be asked
 * before starting a sign-in that adds or names one.
 */
type Connect = MarketSDK['connect'];

/** The SDK's own transport (auth, tracing, errors), which it keeps protected. */
const requestMarket = <T>(connect: Connect, url: string, init?: RequestInit): Promise<T> =>
  (connect as unknown as { request: (url: string, init?: RequestInit) => Promise<T> }).request(
    url,
    init,
  );

/** What Market reports of a connection, beyond the pinned SDK type. */
export type MarketConnection = OAuthConnection & {
  icon?: string;
  /** Whether requests that name only the provider use it. Absent on an older Market. */
  isDefault?: boolean;
};

/** Tells an account id from a value a tool of the provider takes itself. */
const ACCOUNT_ID_PREFIX = 'lnk_market_';

const toAccountId = (connectionId: number) => `${ACCOUNT_ID_PREFIX}${connectionId}`;

/** The Market connection of an account id. */
export const toConnectionId = (accountId: string): number | undefined => {
  const digits = accountId.startsWith(ACCOUNT_ID_PREFIX)
    ? accountId.slice(ACCOUNT_ID_PREFIX.length)
    : '';
  return /^[1-9]\d*$/.test(digits) ? Number(digits) : undefined;
};

/** Every connection. An older Market lists one per provider, as it has no more. */
export const listEveryConnection = async (
  connect: Connect,
  init?: RequestInit,
): Promise<MarketConnection[]> => {
  const response = await requestMarket<{ connections?: MarketConnection[] }>(
    connect,
    '/connect/connections?all=true',
    init,
  );
  return response.connections ?? [];
};

/** The connection a request naming only the provider uses, of each provider. */
export const pickDefaultConnections = <T extends { isDefault?: boolean }>(connections: T[]): T[] =>
  connections.filter((connection) => connection.isDefault !== false);

const readName = ({ id, providerEmail, providerName, providerUsername }: MarketConnection) =>
  [providerUsername, providerEmail, providerName].find((name) => name?.trim())?.trim() ??
  `Account ${id}`;

/**
 * The accounts of one provider, the default first. The model tells them apart by
 * name, so one that repeats carries its connection id.
 */
export const toSkillAccounts = (
  connections: MarketConnection[],
  provider: string,
): LobehubSkillAccount[] => {
  const own = connections
    .filter((connection) => connection.providerId === provider && !!connection.id)
    .sort((a, b) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false));
  const names = own.map(readName);
  return own.map((connection, index) => {
    const name = names[index];
    const repeats = names.filter((other) => other === name).length > 1;
    return {
      id: toAccountId(connection.id!),
      lastAuthorizationId: connection.lastAuthorizationId ?? undefined,
      name: repeats ? `${name} (${connection.id})` : name,
    };
  });
};

/** Each tool of a manifest asking which account to run on, when there are several. */
export const withSkillAccounts = <T extends Pick<LobeToolManifest, 'accountParam' | 'api'>>(
  manifest: T,
  accounts: { id: string; name: string }[],
  { isShareVisitor }: { isShareVisitor?: boolean } = {},
): T => {
  if (accounts.length < 2) return manifest;
  // A visitor runs on the owner's accounts, without learning whose they are
  const choices = isShareVisitor
    ? accounts.map(({ id }, index) => ({ id, name: `Account ${index + 1}` }))
    : accounts;
  const param = resolveConnectorLinkParam(manifest.api.map((api) => api.parameters));
  return {
    ...manifest,
    accountParam: param,
    api: manifest.api.map((api) => ({
      ...api,
      parameters: injectConnectorLinkParam(
        (api.parameters ?? {}) as Record<string, unknown>,
        choices,
        param,
      ) as (typeof api)['parameters'],
    })),
  };
};

const findAccountArg = (args: Record<string, any>) =>
  Object.keys(args).find(
    (name) => isConnectorLinkParam(name) && toConnectionId(String(args[name])) !== undefined,
  );

/** The arguments the provider received, for a record of the call. */
export const omitAccountArg = (args: Record<string, any>): Record<string, any> => {
  const param = findAccountArg(args);
  if (!param) return args;
  const { [param]: _, ...rest } = args;
  return rest;
};

/** As long as the other reads of the connection list may take. */
const LOOKUP_TIMEOUT_MS = 10_000;

export interface SkillAccountCall {
  args: Record<string, any>;
  /** The connection to run on; none for the provider's only one. */
  connectionId?: number;
}

/**
 * The account one call runs on, and its arguments without the selector.
 *
 * Throws `ConnectorLinkSelectionError` when several are connected and the call
 * names none, or names one that is gone: another person's account must not be
 * used instead. A call whose tools offered no choice, and that names none, needs
 * no lookup. When the lookup fails the call fails with it.
 */
export const resolveSkillAccountCall = async (
  connect: Connect,
  params: {
    args?: Record<string, any>;
    isShareVisitor?: boolean;
    /** The tools the call was made from, when known. */
    manifest?: { accountParam?: string };
    /** The same without a manifest: whether those tools offered a choice, when known. */
    offeredAccounts?: boolean;
    provider: string;
    signal?: AbortSignal;
  },
): Promise<SkillAccountCall> => {
  const { args = {}, isShareVisitor, manifest, offeredAccounts, provider, signal } = params;
  // Named without being offered: picked when the provider still had several
  const param = findAccountArg(args) ?? manifest?.accountParam;
  if ((manifest || offeredAccounts === false) && !param) return { args };

  const accounts = toSkillAccounts(
    await listEveryConnection(connect, {
      signal: signal ?? AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    }),
    provider,
  );
  // Nothing to choose from: Market answers that the provider is not connected
  if (accounts.length === 0 && !param) return { args };
  if (accounts.length === 1 && !(param && Object.hasOwn(args, param))) return { args };

  const { argsStr, link } = selectConnectorLink(accounts, {
    argsStr: JSON.stringify(args),
    isShareVisitor,
    param,
  });
  return { args: JSON.parse(argsStr), connectionId: toConnectionId(link.id) };
};

/**
 * Call a tool of a provider on the account its arguments select. With nothing to
 * select from, the request is the one an older Market knows.
 */
export const callSkillTool = async (
  market: Pick<MarketSDK, 'connect' | 'skills'>,
  provider: string,
  params: Omit<Parameters<typeof resolveSkillAccountCall>[1], 'provider'> & {
    tool: string;
    topicId?: string;
  },
) => {
  const { signal, tool, topicId } = params;
  const { args, connectionId } = await resolveSkillAccountCall(market.connect, {
    ...params,
    provider,
  });
  const call = { args, tool, topicId, ...(connectionId !== undefined && { connectionId }) };
  return signal
    ? market.skills.callTool(provider, call, { signal })
    : market.skills.callTool(provider, call);
};

/** What the model reads when it has to select an account first. Nothing ran. */
export const accountSelectionFailure = (error: unknown) =>
  error instanceof ConnectorLinkSelectionError
    ? {
        content: error.message,
        error: { code: 'ACCOUNT_SELECTION_REQUIRED', message: error.message },
        success: false as const,
      }
    : undefined;

/** Whether this Market lets an account hold several connections to the provider. */
export const supportsSeveralAccounts = async (
  connect: Connect,
  provider: string,
): Promise<boolean> => {
  const { providers } = await requestMarket<{
    providers?: { id: string; multipleConnections?: boolean }[];
  }>(connect, '/connect/providers');
  return !!providers?.some((item) => item.id === provider && item.multipleConnections === true);
};

/** Start signing in to one more account, or to a connected one again. */
export const authorizeSkillAccount = (
  connect: Connect,
  provider: string,
  params: { connectionId?: number; redirectUri?: string },
): Promise<AuthorizeResponse & { authorization_id?: string }> => {
  const body = {
    ...(params.connectionId === undefined
      ? { add_connection: true }
      : { connection_id: params.connectionId }),
    redirect_uri: params.redirectUri,
  };
  return connect.authorize(provider, body);
};

/** Disconnect one account. A route of its own, which an older Market answers with 404. */
export const revokeSkillAccount = async (
  connect: Connect,
  provider: string,
  connectionId: number,
): Promise<void> => {
  await requestMarket(
    connect,
    `/connect/${encodeURIComponent(provider)}/connections/${connectionId}`,
    { method: 'DELETE' },
  );
};
