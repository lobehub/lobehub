import type { LobeChatDatabase } from '@lobechat/database';
import type { oidcClients } from '@lobechat/database/schemas';
import { type Client, Code, ConnectError } from '@lobechat/proto/client';
import { type App, AppType, ClientService } from '@lobechat/proto/oidc';
import type { CreateOAuthAppParams, UpdateOAuthAppParams } from '@lobechat/types';

import { OidcClientModel } from '@/database/models/oidcClient';
import { issueRegistrationToken } from '@/libs/oidc-provider/openPlatform';
import { oidcServiceClient } from '@/libs/oidc-provider/service';

type AppRow = typeof oidcClients.$inferSelect;

/** An app without its secret. Only creating and rotating return one, once. */
export type OAuthApp = Omit<AppRow, 'accessedAt' | 'clientSecret'> & { hasSecret: boolean };

type CreateParams = CreateOAuthAppParams & { scopes?: string[] };
type UpdateParams = UpdateOAuthAppParams & { scopes?: string[] };

/** The OAuth apps of a user, or of a workspace. Changing an app that is not there does nothing. */
export interface OAuthAppStore {
  create: (params: CreateParams) => Promise<{ app: OAuthApp; secret?: string }>;
  /** A single-use token that lets a program register one app for this owner. */
  createRegistrationToken: () => Promise<{ expiresAt: Date; token: string }>;
  delete: (id: string) => Promise<void>;
  findById: (id: string) => Promise<OAuthApp | undefined>;
  list: () => Promise<OAuthApp[]>;
  /** Records that the app has moved to the issuer of new apps, and so counts as one of them. */
  markIssuerMigrated: (id: string) => Promise<void>;
  /** The app's first secret, or a new one. `undefined` for an app that does not use one. */
  rotateSecret: (id: string) => Promise<string | undefined>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  update: (id: string, value: UpdateParams) => Promise<void>;
}

const withoutSecret = ({ accessedAt: _, clientSecret, ...rest }: AppRow): OAuthApp => ({
  ...rest,
  hasSecret: !!clientSecret,
});

const localStore = (db: LobeChatDatabase, userId: string, workspaceId?: string): OAuthAppStore => {
  const model = new OidcClientModel(db, userId, workspaceId);
  return {
    create: async (params) => {
      const { client, secret } = await model.create(params);
      return { app: withoutSecret(client), secret };
    },
    createRegistrationToken: () => issueRegistrationToken(db, { userId, workspaceId }),
    delete: model.delete,
    findById: async (id) => {
      const app = await model.findById(id);
      return app && withoutSecret(app);
    },
    list: async () => (await model.list()).map(withoutSecret),
    markIssuerMigrated: async (id) => {
      await model.markIssuerMigrated(id);
    },
    rotateSecret: model.rotateSecret,
    setEnabled: async (id, enabled) => {
      await model.setEnabled(id, enabled);
    },
    update: async (id, value) => {
      await model.update(id, value);
    },
  };
};

type Timestamp = App['createdAt'];

const toDate = (at: Timestamp) =>
  at ? new Date(Number(at.seconds) * 1000 + Math.trunc(at.nanos / 1_000_000)) : null;

const fromMessage = (app: App): OAuthApp => ({
  applicationType: app.applicationType ?? null,
  clientUri: app.clientUri ?? null,
  createdAt: toDate(app.createdAt)!,
  description: app.description ?? null,
  enabled: app.enabled ?? null,
  grants: app.grantTypes,
  hasSecret: app.hasSecret,
  id: app.id,
  isFirstParty: app.firstParty ?? null,
  issuerMigratedAt: toDate(app.issuerMigratedAt),
  lastUsedAt: toDate(app.lastUsedAt),
  logoUri: app.logoUri ?? null,
  name: app.name,
  policyUri: app.policyUri ?? null,
  redirectUris: app.redirectUris,
  responseTypes: app.responseTypes,
  scopes: app.scopes,
  tokenEndpointAuthMethod: app.tokenEndpointAuthMethod ?? null,
  tosUri: app.tosUri ?? null,
  updatedAt: toDate(app.updatedAt)!,
  userId: app.creatorId || null,
  workspaceId: app.workspaceId || null,
});

/** `undefined` when the owner has no such app, or when the app does not support the change. */
const orNothing = async <T>(call: Promise<T>): Promise<T | undefined> => {
  try {
    return await call;
  } catch (error) {
    const { code } = ConnectError.from(error);
    if (code === Code.NotFound || code === Code.FailedPrecondition) return undefined;
    throw error;
  }
};

const remoteStore = (
  client: Client<typeof ClientService>,
  accountId: string,
  workspaceId?: string,
): OAuthAppStore => {
  const owner = { accountId, workspaceId };
  return {
    create: async ({ description, issueSecret, logoUri, name, redirectUris, scopes, type }) => {
      const { app, secret } = await client.createClient({
        description,
        issueSecret,
        logoUri,
        name,
        owner,
        redirectUris,
        scopes,
        type: type === 'web' ? AppType.WEB : AppType.DEVICE,
      });
      return { app: fromMessage(app!), secret: secret || undefined };
    },
    createRegistrationToken: async () => {
      const { expiresAt, token } = await client.createRegistrationToken({ owner });
      return { expiresAt: toDate(expiresAt)!, token };
    },
    delete: async (id) => {
      await orNothing(client.deleteClient({ id, owner }));
    },
    findById: async (id) => {
      const found = await orNothing(client.getClient({ id, owner }));
      return found?.app && fromMessage(found.app);
    },
    list: async () => (await client.listClients({ owner })).apps.map(fromMessage),
    markIssuerMigrated: async (id) => {
      await orNothing(client.markClientIssuerMigrated({ id, owner }));
    },
    rotateSecret: async (id) => (await orNothing(client.rotateClientSecret({ id, owner })))?.secret,
    setEnabled: async (id, enabled) => {
      await orNothing(client.setClientEnabled({ enabled, id, owner }));
    },
    update: async (id, { description, logoUri, name, redirectUris, scopes }) => {
      await orNothing(
        client.updateClient({
          description,
          id,
          logoUri: logoUri === null ? '' : logoUri,
          name,
          owner,
          redirectUris: redirectUris && { values: redirectUris },
          scopes: scopes && { values: scopes },
        }),
      );
    },
  };
};

export const oauthAppStore = (
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string,
): OAuthAppStore => {
  const remote = oidcServiceClient(ClientService);
  return remote ? remoteStore(remote, userId, workspaceId) : localStore(db, userId, workspaceId);
};
