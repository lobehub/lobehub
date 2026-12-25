import { API_KEY_FULL_ACCESS_SCOPE, isValidApiKeyScope } from '@lobechat/const';
import {
  MAX_OAUTH_REDIRECT_URIS,
  normalizeRedirectUris,
  validateRedirectUri,
} from '@lobechat/utils/oauthApp';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { getOpenPlatformFlags } from '@/libs/oidc-provider/openPlatform';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { oauthAppIssuers } from '@/server/services/oidc/appIssuer';
import { type OAuthAppStore, oauthAppStore } from '@/server/services/oidc/apps';

const oauthAppProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;

  return opts.next({
    ctx: {
      oauthApps: oauthAppStore(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
    },
  });
});

const oauthAppWriteProcedure = oauthAppProcedure.use(requireWorkspaceRoleWhenScoped('admin'));

/**
 * A client_credentials app acts as the person who created it, with their
 * workspace role. Any workspace admin may manage the app, so without this
 * check one admin could rotate another's secret, or switch the app on, and
 * mint tokens that act as that other person. Disabling and deleting stay open
 * to every admin: they only take power away.
 */
const assertMachineClientCreator = async (
  ctx: { oauthApps: OAuthAppStore; userId: string },
  id: string,
) => {
  const client = await ctx.oauthApps.findById(id);

  if (client?.grants?.includes('client_credentials') && client.userId !== ctx.userId) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the creator of a client_credentials app can issue its secret or enable it',
    });
  }
};

/**
 * A logo must be a web URL: it becomes the OIDC client's `logo_uri`, and
 * oidc-provider rejects the whole client as `invalid_client_metadata` when that
 * is anything else, such as an inline `data:` image.
 */
const logoUriSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'https:' || protocol === 'http:';
    } catch {
      return false;
    }
  }, 'logoUri.notWebUrl');

const redirectUrisSchema = z
  .array(z.string().max(2000))
  .max(MAX_OAUTH_REDIRECT_URIS)
  .transform(normalizeRedirectUris)
  .superRefine((uris, ctx) => {
    // An authorization-code client with no callback can never complete a login,
    // so a list that normalizes to empty is rejected wherever one is supplied.
    if (uris.length === 0) ctx.addIssue({ code: 'custom', message: 'redirectUri.required' });

    for (const uri of uris) {
      const issue = validateRedirectUri(uri);
      if (issue) ctx.addIssue({ code: 'custom', message: `redirectUri.${issue}`, params: { uri } });
    }
  });

/** The OIDC scopes every app may request; also what an app registers by default. */
const OIDC_APP_SCOPES: ReadonlySet<string> = new Set([
  'openid',
  'profile',
  'email',
  'offline_access',
]);

/**
 * API key scopes (`agent:read`, …) become OAuth scopes only when the server
 * switches on `OIDC_ENABLE_API_SCOPES` — the same flag that adds them to the
 * provider's scope catalog. An app may not register one otherwise: the
 * provider refuses a client whose `scope` names a scope outside its catalog,
 * which would make the app unusable.
 */
const apiScopesEnabled = () => process.env.OIDC_ENABLE_API_SCOPES === '1';

const MAX_OAUTH_APP_SCOPES = 64;

/**
 * The scopes an app may request, replacing the registered list. Full access
 * (`*`) is never an OAuth scope: an app names each capability it needs, and
 * the user sees each one on the consent page.
 */
const scopesSchema = z
  .array(z.string().max(64))
  .min(1)
  .max(MAX_OAUTH_APP_SCOPES)
  .transform((scopes) => [...new Set(scopes.map((scope) => scope.trim()).filter(Boolean))])
  .superRefine((scopes, ctx) => {
    if (scopes.length === 0) ctx.addIssue({ code: 'custom', message: 'scope.required' });

    for (const scope of scopes) {
      if (OIDC_APP_SCOPES.has(scope)) continue;

      const isApiScope = scope !== API_KEY_FULL_ACCESS_SCOPE && isValidApiKeyScope(scope);
      if (isApiScope && apiScopesEnabled()) continue;

      ctx.addIssue({
        code: 'custom',
        message: isApiScope ? 'scope.apiScopesDisabled' : 'scope.notAllowed',
        params: { scope },
      });
    }
  });

export const oauthAppRouter = router({
  create: oauthAppWriteProcedure
    .input(
      // Redirect URIs are configured on the app page after creation, so a web
      // app may start with none; it simply cannot complete a login until one is
      // added, and the provider refuses any unregistered redirect in the meantime.
      z.object({
        description: z.string().max(500).optional(),
        // Defaults to the original contract: a web app's secret is issued at
        // creation and returned once. Clients released before generate-on-demand
        // (cached PWA tabs, shipped desktop builds) omit this and can only obtain
        // a first secret from this response — their detail page offers rotation
        // only once a secret exists. The current UI sends `false`.
        issueSecret: z.boolean().default(true),
        logoUri: logoUriSchema.optional(),
        name: z.string().min(1).max(64),
        redirectUris: redirectUrisSchema.optional(),
        scopes: scopesSchema.optional(),
        type: z.enum(['device', 'web']).default('device'),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { app, secret } = await ctx.oauthApps.create(input);
      const issuerOf = await oauthAppIssuers();

      return { ...app, clientSecret: secret, ...issuerOf(app) };
    }),

  /**
   * Mints a single-use initial access token for RFC 7591 dynamic registration.
   * The client it registers belongs to the caller (and the current workspace),
   * exactly like an app created on this page. Returned once, never stored in
   * plaintext anywhere the caller can read it back.
   */
  createRegistrationToken: oauthAppWriteProcedure.mutation(async ({ ctx }) => {
    if (!getOpenPlatformFlags().dynamicRegistration) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Dynamic client registration is not enabled on this server',
      });
    }

    const [created, issuerOf] = await Promise.all([
      ctx.oauthApps.createRegistrationToken(),
      oauthAppIssuers(),
    ]);
    return { ...created, issuer: issuerOf({ createdAt: new Date() }).issuer };
  }),

  delete: oauthAppWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.oauthApps.delete(input.id);
    }),

  getById: oauthAppProcedure.input(z.object({ id: z.string() })).query(async ({ input, ctx }) => {
    const [app, issuerOf] = await Promise.all([
      ctx.oauthApps.findById(input.id),
      oauthAppIssuers(),
    ]);
    return app && { ...app, ...issuerOf(app) };
  }),

  list: oauthAppProcedure.query(async ({ ctx }) => {
    const [apps, issuerOf] = await Promise.all([ctx.oauthApps.list(), oauthAppIssuers()]);
    return apps.map((app) => ({ ...app, ...issuerOf(app) }));
  }),

  /**
   * The owner says that the app has moved to the issuer of new apps. From then on it is one of
   * them: the address at `APP_URL` refuses it.
   */
  markIssuerMigrated: oauthAppWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const [app, issuerOf] = await Promise.all([
        ctx.oauthApps.findById(input.id),
        oauthAppIssuers(),
      ]);
      if (!app) throw new TRPCError({ code: 'NOT_FOUND' });

      if (issuerOf(app).nextIssuer) await ctx.oauthApps.markIssuerMigrated(input.id);
      else if (!app.issuerMigratedAt)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'There is no other issuer for this app to move to',
        });
    }),

  /** Which OAuth open platform capabilities the server has switched on. */
  openPlatform: oauthAppProcedure.query(() => {
    const flags = getOpenPlatformFlags();

    return {
      apiScopes: flags.apiScopes,
      clientCredentials: flags.clientCredentials,
      dynamicRegistration: flags.dynamicRegistration,
      registrationApproval: flags.registrationApproval,
    };
  }),

  rotateSecret: oauthAppWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertMachineClientCreator(ctx, input.id);

      const clientSecret = await ctx.oauthApps.rotateSecret(input.id);

      if (!clientSecret) throw new TRPCError({ code: 'NOT_FOUND' });

      return { clientSecret };
    }),

  setEnabled: oauthAppWriteProcedure
    .input(z.object({ enabled: z.boolean(), id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      if (input.enabled) await assertMachineClientCreator(ctx, input.id);

      return ctx.oauthApps.setEnabled(input.id, input.enabled);
    }),

  update: oauthAppWriteProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({
          description: z.string().max(500).optional(),
          // `null` removes the logo.
          logoUri: logoUriSchema.nullable().optional(),
          name: z.string().min(1).max(64).optional(),
          redirectUris: redirectUrisSchema.optional(),
          scopes: scopesSchema.optional(),
        }),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.oauthApps.update(input.id, input.value);
    }),
});
