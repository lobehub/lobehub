import { getServerDB } from '@lobechat/database';
import { oidcClients, users } from '@lobechat/database/schemas';
import { InteractionService } from '@lobechat/proto/oidc';
import debug from 'debug';
import { eq } from 'drizzle-orm';

import { defaultClients } from '@/libs/oidc-provider/config';
import { createContextForInteractionDetails } from '@/libs/oidc-provider/http-adapter';
import { isInteractionSessionGone } from '@/libs/oidc-provider/interactionSession';
import { API_AUDIENCE, type OIDCProvider } from '@/libs/oidc-provider/provider';
import { oidcServiceClient } from '@/libs/oidc-provider/service';
import { mayLinkTo, mayShowLogo } from '@/libs/oidc-provider/urlClients';

import { getOIDCProvider } from './oidcProvider';
import { RemoteOidcBackend } from './remoteBackend';
import {
  type ConsentClientMetadata,
  InteractionNotFoundError,
  type OidcBackend,
  type OidcInteraction,
} from './types';

const log = debug('lobe-oidc:service');

const CLI_CLIENT_ID = 'lobehub-cli';
const CLI_SCOPES = 'openid profile email offline_access';

const firstPartyClientIds = new Set(defaultClients.map((client) => client.client_id));

/** The provider built into this server, and the choice between it and the Go service. */
export class OIDCService implements OidcBackend {
  private provider: OIDCProvider;

  constructor(provider: OIDCProvider) {
    this.provider = provider;
  }
  static async initialize(): Promise<OidcBackend> {
    const remote = oidcServiceClient(InteractionService);
    if (remote) return new RemoteOidcBackend(remote);

    const provider = await getOIDCProvider();

    return new OIDCService(provider);
  }

  async findAuthorizationCodeResource(code: string) {
    const authorizationCode = await this.provider.AuthorizationCode.find(code);
    return authorizationCode?.resource;
  }

  async getInteractionDetails(uid: string) {
    const { req, res } = await createContextForInteractionDetails(uid);
    const details = await this.provider.interactionDetails(req, res).catch((error) => {
      if (isInteractionSessionGone(error)) throw new InteractionNotFoundError({ cause: error });
      throw error;
    });
    // The provider only looks at the cookie, which another tab may have replaced. The page of one
    // authorization must not answer the other one.
    if (details.uid !== uid) throw new InteractionNotFoundError();
    return details;
  }

  async getInteractionResult(uid: string, result: any) {
    const { req, res } = await createContextForInteractionDetails(uid);
    return this.provider.interactionResult(req, res, result);
  }

  async finishInteraction(uid: string, result: any) {
    const { req, res } = await createContextForInteractionDetails(uid);
    return this.provider.interactionFinished(req, res, result, { mergeWithLastSubmission: true });
  }

  async findOrCreateGrants(accountId: string, clientId: string, existingGrantId?: string) {
    // 2. Find or create Grant object
    let grant;
    if (existingGrantId) {
      // If a previous interaction step already associated a Grant
      grant = await this.provider.Grant.find(existingGrantId);
      log('Found existing grantId: %s', existingGrantId);
      if (grant) {
        const accountMismatch = grant.accountId && grant.accountId !== accountId;
        const clientMismatch = grant.clientId && grant.clientId !== clientId;

        // Leave the other grant in place: it still backs the tokens its own account or client
        // holds, so destroying it would sign them out elsewhere. Only stop reusing it here.
        if (accountMismatch || clientMismatch) {
          log(
            'Not reusing grant %s (stored account=%s, client=%s; expected account=%s, client=%s)',
            existingGrantId,
            grant.accountId,
            grant.clientId,
            accountId,
            clientId,
          );
          grant = undefined;
        }
      } else {
        log('Existing grantId %s not found in storage, will create a new grant', existingGrantId);
      }
    }

    if (!grant) {
      // If not found or no existingGrantId, create a new one
      grant = new this.provider.Grant({
        accountId,
        clientId,
      });
      log('Created new Grant for account %s and client %s', accountId, clientId);
    }

    return grant;
  }

  /**
   * Grant everything a consent prompt is asking for and return the saved grant's id: what the
   * user approves on the consent page, or what an app's own sign-in approves for them.
   */
  async grantConsentPrompt(accountId: string, details: OidcInteraction) {
    const clientId = details.params.client_id as string;
    const grant = await this.findOrCreateGrants(accountId, clientId, details.grantId);
    const promptDetails = details.prompt.details ?? {};

    const missingOIDCScope = (promptDetails.missingOIDCScope as string[]) || [];
    grant.addOIDCScope(missingOIDCScope.join(' '));
    log('Added OIDC scopes to grant: %s', missingOIDCScope.join(' '));

    const missingOIDCClaims = (promptDetails.missingOIDCClaims as string[]) || [];
    grant.addOIDCClaims(missingOIDCClaims);
    log('Added OIDC claims to grant: %s', missingOIDCClaims.join(' '));

    const missingResourceScopes =
      (promptDetails.missingResourceScopes as Record<string, string[]>) || {};
    for (const [indicator, scopes] of Object.entries(missingResourceScopes)) {
      grant.addResourceScope(indicator, scopes.join(' '));
      log('Added resource scopes for %s to grant: %s', indicator, scopes.join(' '));
    }

    const grantId = await grant.save();
    log('Saved grant with ID: %s', grantId);
    return grantId;
  }

  async approveConsent(details: OidcInteraction, accountId: string) {
    const grantId = await this.grantConsentPrompt(accountId, details);
    return this.getInteractionResult(details.uid, { consent: { grantId } });
  }

  /**
   * Mint a one-time pairing code that `lh login --pair <code>` redeems without a browser.
   *
   * The code is a device code the signed-in user has already approved: it carries the same
   * account, grant, scope and resource the browser confirm step would have written, so the CLI
   * redeems it at the ordinary device-code token endpoint and gets the same tokens (refresh
   * token included) as an interactive `lh login`. The provider enforces the rest — the code
   * expires with the DeviceCode TTL and is consumed on first redemption.
   */
  async createCliPairingCode(accountId: string) {
    const client = await this.provider.Client.find(CLI_CLIENT_ID);
    if (!client) throw new Error(`OIDC client ${CLI_CLIENT_ID} is not registered`);

    // Mirrors what consent grants an interactive `lh login`: the OIDC scopes it requests. Those
    // name no resource scope, so the API audience still lands on the access token through the
    // code's `resource`, exactly as in the browser flow.
    const grant = new this.provider.Grant({ accountId, clientId: CLI_CLIENT_ID });
    grant.addOIDCScope(CLI_SCOPES);
    const grantId = await grant.save();

    const deviceCode = new this.provider.DeviceCode({
      accountId,
      authTime: Math.floor(Date.now() / 1000),
      client,
      deviceInfo: {},
      grantId,
      params: { client_id: CLI_CLIENT_ID, resource: API_AUDIENCE, scope: CLI_SCOPES },
      resource: API_AUDIENCE,
      scope: CLI_SCOPES,
      // Approved up front, so there is no user code to type in; empty keeps it out of the
      // adapter's user-code column and unreachable from the verification page.
      userCode: '',
    });
    const code = await deviceCode.save();
    log('Created CLI pairing code for account %s (grant %s)', accountId, grantId);

    return { code, expiresIn: deviceCode.expiration };
  }

  async getClientMetadata(clientId: string) {
    const client = await this.provider.Client.find(clientId);
    return client?.metadata();
  }

  async getConsentClientMetadata(clientId: string): Promise<ConsentClientMetadata> {
    const clientDetail = await this.getClientMetadata(clientId);
    const isFirstParty = firstPartyClientIds.has(clientId);

    const policyUri = clientDetail?.policy_uri as string | undefined;

    const base: ConsentClientMetadata = {
      clientName: clientDetail?.client_name as string | undefined,
      isFirstParty,
      logo: mayShowLogo(clientId) ? (clientDetail?.logo_uri as string | undefined) : undefined,
      policyUri: policyUri && mayLinkTo(clientId, policyUri) ? policyUri : undefined,
    };

    if (isFirstParty) return base;

    const db = await getServerDB();
    const [record] = await db
      .select({
        name: oidcClients.name,
        policyUri: oidcClients.policyUri,
        userId: oidcClients.userId,
      })
      .from(oidcClients)
      .where(eq(oidcClients.id, clientId))
      .limit(1);

    if (!record) return base;

    let developerName: string | undefined;
    if (record.userId) {
      const [owner] = await db
        .select({ fullName: users.fullName, username: users.username })
        .from(users)
        .where(eq(users.id, record.userId))
        .limit(1);
      developerName = owner?.fullName || owner?.username || undefined;
    }

    return {
      clientName: base.clientName ?? record.name,
      developerName,
      isFirstParty: false,
      logo: base.logo,
      policyUri: base.policyUri ?? record.policyUri ?? undefined,
    };
  }
}

export { getOIDCProvider } from './oidcProvider';
export type { ConsentClientMetadata } from './types';
