import { getServerDB } from '@lobechat/database';
import { users } from '@lobechat/database/schemas';
import { type Client, Code, ConnectError } from '@lobechat/proto/client';
import type { InteractionService } from '@lobechat/proto/oidc';
import { eq } from 'drizzle-orm';

import { requestCookies } from '@/server/utils/requestScope';

import {
  type ConsentClientMetadata,
  InteractionNotFoundError,
  type OidcBackend,
  type OidcInteraction,
  type OidcInteractionResult,
} from './types';

const INTERACTION_COOKIE = '_interaction';

type InteractionClient = Client<typeof InteractionService>;
type Reference = NonNullable<Parameters<InteractionClient['getInteraction']>[0]['interaction']>;

const isNotFound = (error: unknown) => ConnectError.from(error).code === Code.NotFound;

/**
 * The interactions a page may mean, the likelier one first. The cookie proves that this browser
 * started one here. An authorization on the OIDC service's own domain leaves no cookie here, so
 * only the address names it, and the service accepts that for no other interaction.
 */
const referencesTo = (uid: string): Reference[] => {
  const cookies = requestCookies();
  const value = cookies.get(INTERACTION_COOKIE);
  const byUid: Reference = { by: { case: 'uid', value: uid } };
  if (!value) return [byUid];

  const signature = cookies.get(`${INTERACTION_COOKIE}.sig`) ?? '';
  const byCookie: Reference = { by: { case: 'cookie', value: { signature, value } } };
  return value === uid ? [byCookie] : [byUid, byCookie];
};

/** Asks the OIDC service written in Go. */
export class RemoteOidcBackend implements OidcBackend {
  constructor(private readonly client: InteractionClient) {}

  private async find(uid: string) {
    for (const interaction of referencesTo(uid)) {
      try {
        return { interaction, response: await this.client.getInteraction({ interaction }) };
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    throw new InteractionNotFoundError();
  }

  async approveConsent(uid: string, accountId: string) {
    const { interaction } = await this.find(uid);
    const { continueUrl } = await this.client.completeInteraction({
      answer: { case: 'consent', value: { accountId } },
      interaction,
    });
    return continueUrl;
  }

  async createCliPairingCode(accountId: string) {
    const { code, expiresIn } = await this.client.createPairingCode({ accountId });
    return { code, expiresIn: Number(expiresIn?.seconds ?? 0) };
  }

  async findAuthorizationCodeResource(code: string) {
    const { resource } = await this.client.getAuthorizationCodeResource({ code });
    return resource || undefined;
  }

  async getConsentClientMetadata(clientId: string): Promise<ConsentClientMetadata> {
    const { client } = await this.client.describeClient({ clientId }).catch((error) => {
      if (isNotFound(error)) return { client: undefined };
      throw error;
    });
    if (!client) return { isFirstParty: false };

    let developerName: string | undefined;
    if (client.ownerId) {
      const db = await getServerDB();
      const [owner] = await db
        .select({ fullName: users.fullName, username: users.username })
        .from(users)
        .where(eq(users.id, client.ownerId))
        .limit(1);
      developerName = owner?.fullName || owner?.username || undefined;
    }
    return {
      clientName: client.name || undefined,
      ...(!client.builtIn && { developerName }),
      isFirstParty: client.builtIn,
      logo: client.logoUri || undefined,
      policyUri: client.policyUri || undefined,
    };
  }

  async getInteractionDetails(uid: string): Promise<OidcInteraction> {
    const { response } = await this.find(uid);
    return {
      deviceCode: response.forDevice || undefined,
      directUrl: response.directUrl || undefined,
      lastSubmission: response.loginSubmitted ? { login: true } : undefined,
      params: response.params ?? {},
      prompt: { name: response.prompt },
      session: { accountId: response.sessionAccountId || undefined },
      uid: response.uid,
    };
  }

  async getInteractionResult(uid: string, result: OidcInteractionResult) {
    const { interaction } = await this.find(uid);
    const { continueUrl } = await this.client.completeInteraction({
      answer:
        'login' in result
          ? { case: 'login', value: { accountId: result.login.accountId } }
          : {
              case: 'error',
              value: { code: result.error, description: result.error_description },
            },
      interaction,
    });
    return continueUrl;
  }
}
