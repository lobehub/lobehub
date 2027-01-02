import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

import { passkey, type PasskeyOptions } from '@better-auth/passkey';
import { createAuthEndpoint, sessionMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

import { PASSKEY_RP_HEADER } from '@/libs/better-auth/constants';

export interface PasskeyPluginOptions {
  /**
   * A relying party ID this deployment used before `rpID`. Passkeys bound to it keep working:
   * a browser or app only offers a passkey for the exact RP ID it was created with, so changing
   * the ID would otherwise lock those users out.
   */
  legacyRpID?: string;
  origin?: string[];
  rpID?: string;
  rpName: string;
}

interface PasskeyRecord {
  id: string;
  rpId?: string | null;
}

interface CeremonyContext {
  body?: { response?: { response?: { authenticatorData?: unknown } } };
  headers?: HeadersInit;
}

const RP_ID_HASH_LENGTH = 32;

/**
 * Clients released before the RP ID changed cannot say which one they need, and an installed app
 * is only entitled to the domain it was built for. So a request that names no RP gets the legacy
 * one, and clients that support the current RP ask for it.
 */
const requestsLegacyRp = (ctx: CeremonyContext) =>
  new Headers(ctx.headers).get(PASSKEY_RP_HEADER) !== 'current';

/** Every assertion is signed over the SHA-256 of the RP ID it was made for. */
const isSignedForRp = (ctx: CeremonyContext, rpID: string) => {
  const authenticatorData = ctx.body?.response?.response?.authenticatorData;
  if (typeof authenticatorData !== 'string') return false;

  return Buffer.from(authenticatorData, 'base64url')
    .subarray(0, RP_ID_HASH_LENGTH)
    .equals(createHash('sha256').update(rpID).digest());
};

/**
 * Better Auth's passkey plugin, recording the RP ID and last use of each passkey, and optionally
 * accepting passkeys of a second, legacy RP ID.
 *
 * The plugin supports one static RP ID, so a second instance configured with the legacy ID
 * handles the ceremonies that belong to it. Both share the plugin's challenge cookie and table.
 */
export const createPasskeyPlugin = ({ legacyRpID, origin, rpID, rpName }: PasskeyPluginOptions) => {
  /** The RP ID of the registration being saved, when it is not `rpID`. */
  const registrationRpID = new AsyncLocalStorage<string>();

  const createInstance = (instanceRpID?: string) =>
    passkey({
      authentication: {
        afterVerification: async ({ clientData, ctx }) => {
          await ctx.context.adapter.update({
            model: 'passkey',
            update: { lastUsedAt: new Date() },
            where: [{ field: 'credentialID', value: clientData.id }],
          });
        },
      },
      origin,
      rpID: instanceRpID,
      // Some security keys only derive secrets when they were asked to at registration. Advanced
      // security recovers the master key with one. Where it is not supported, this does nothing.
      registration: { extensions: { prf: {} } as AuthenticationExtensionsClientInputs },
      rpName,
    } satisfies PasskeyOptions);

  const current = createInstance(rpID);
  const plugin = {
    ...current,
    schema: {
      passkey: {
        ...current.schema.passkey,
        fields: {
          ...current.schema.passkey.fields,
          lastUsedAt: { input: false, required: false, type: 'date' as const },
          rpId: {
            defaultValue: () => registrationRpID.getStore() ?? rpID,
            input: false,
            required: false,
            type: 'string' as const,
          },
        },
      },
    },
  } satisfies BetterAuthPlugin;

  if (!legacyRpID) return plugin;

  const legacy = createInstance(legacyRpID);

  const withLegacyRp = <Endpoint extends (ctx: any) => any>(
    currentEndpoint: Endpoint,
    legacyEndpoint: Endpoint,
    usesLegacyRp: (ctx: CeremonyContext) => boolean = requestsLegacyRp,
  ) =>
    // Better Auth reads the route from the endpoint's own properties.
    Object.assign(
      (ctx: any) =>
        usesLegacyRp(ctx)
          ? registrationRpID.run(legacyRpID, () => legacyEndpoint(ctx))
          : currentEndpoint(ctx),
      currentEndpoint,
    ) as Endpoint;

  return {
    ...plugin,
    endpoints: {
      ...current.endpoints,
      generatePasskeyAuthenticationOptions: withLegacyRp(
        current.endpoints.generatePasskeyAuthenticationOptions,
        legacy.endpoints.generatePasskeyAuthenticationOptions,
      ),
      generatePasskeyRegistrationOptions: withLegacyRp(
        current.endpoints.generatePasskeyRegistrationOptions,
        legacy.endpoints.generatePasskeyRegistrationOptions,
      ),
      /** Marks legacy passkeys, so clients can suggest replacing them without knowing the domains. */
      listPasskeys: createAuthEndpoint(
        current.endpoints.listPasskeys.path,
        { method: 'GET', use: [sessionMiddleware] },
        async (ctx) => {
          const passkeys = await ctx.context.adapter.findMany<PasskeyRecord>({
            model: 'passkey',
            where: [{ field: 'userId', value: ctx.context.session.user.id }],
          });

          return ctx.json(
            passkeys.map((item) => ({
              ...item,
              // Rows saved before the RP ID was recorded all belong to the legacy RP.
              legacy: !item.rpId || item.rpId === legacyRpID,
            })),
          );
        },
      ),
      verifyPasskeyAuthentication: withLegacyRp(
        current.endpoints.verifyPasskeyAuthentication,
        legacy.endpoints.verifyPasskeyAuthentication,
        (ctx) => isSignedForRp(ctx, legacyRpID),
      ),
      verifyPasskeyRegistration: withLegacyRp(
        current.endpoints.verifyPasskeyRegistration,
        legacy.endpoints.verifyPasskeyRegistration,
      ),
    },
  };
};
