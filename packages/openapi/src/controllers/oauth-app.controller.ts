import type { ApiKeyScope } from '@lobechat/const';
import { hasApiKeyScope, isOAuthApiScope } from '@lobechat/const';
import type { Context } from 'hono';

import { BaseController } from '../common/base.controller';
import { ApiException } from '../common/errors';
import { OAuthAppRestService } from '../services/oauth-app.service';
import type {
  CreateOAuthAppRequest,
  OAuthAppListQuery,
  UpdateOAuthAppRequest,
} from '../types/oauth-app.type';

/** OAuth applications: HTTP concerns only — the rules live in the shared `oauthApp` procedures. */
export class OAuthAppController extends BaseController {
  private async service(c: Context) {
    return new OAuthAppRestService(
      await this.getDatabase(),
      this.getUserId(c),
      this.getWorkspaceId(c),
    );
  }

  private async respond(
    c: Context,
    fn: (service: OAuthAppRestService) => Promise<unknown>,
    message: string,
    status: 200 | 201 = 200,
  ): Promise<Response> {
    try {
      return this.success(c, await fn(await this.service(c)), message, status);
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * A credential narrowed by scopes (a restricted API key, a scoped OAuth
   * token, a client_credentials token) may only register API scopes it holds
   * itself: otherwise a machine client with `oauth_app:write` could add
   * `device:operate` to its own app and mint a broader token with its existing
   * secret, with no owner consent. Scopes already on the app (`current`) stay
   * allowed, so such a caller can still narrow a list or edit other fields.
   * Sessions and unscoped OAuth tokens act as the owner and are not bounded.
   */
  private assertScopesGrantable(
    c: Context,
    requested: readonly string[] | undefined,
    current: readonly string[] = [],
  ) {
    const held = c.get('apiKeyScopes') as string[] | null | undefined;
    if (held === undefined || !requested) return;

    const beyond = [
      ...new Set(
        requested.filter(
          (scope) =>
            isOAuthApiScope(scope) &&
            !current.includes(scope) &&
            !hasApiKeyScope(held, scope as ApiKeyScope),
        ),
      ),
    ];
    if (beyond.length > 0) {
      const credential = c.get('authType') === 'apikey' ? 'an API key' : 'an access token';
      throw new ApiException(
        403,
        'forbidden',
        `insufficient_scope: ${credential} cannot grant a scope it does not hold: ${beyond.join(', ')}`,
      );
    }
  }

  private id(c: Context) {
    return this.getParams<{ id: string }>(c).id;
  }

  /** GET /api/v1/oauth-apps */
  async listApps(c: Context) {
    const query = this.getQuery<OAuthAppListQuery>(c);
    return this.respond(c, (s) => s.list(query), 'OAuth apps retrieved successfully');
  }

  /** POST /api/v1/oauth-apps */
  async create(c: Context) {
    const body = await this.getBody<CreateOAuthAppRequest>(c);
    return this.respond(
      c,
      async (s) => {
        this.assertScopesGrantable(c, body.scopes);
        return s.create(body);
      },
      'OAuth app created successfully',
      201,
    );
  }

  /** GET /api/v1/oauth-apps/:id */
  async get(c: Context) {
    return this.respond(c, (s) => s.get(this.id(c)), 'OAuth app retrieved successfully');
  }

  /** PATCH /api/v1/oauth-apps/:id */
  async update(c: Context) {
    const body = await this.getBody<UpdateOAuthAppRequest>(c);
    const id = this.id(c);
    return this.respond(
      c,
      async (s) => {
        if (body.scopes) this.assertScopesGrantable(c, body.scopes, (await s.get(id)).scopes);
        return s.update(id, body);
      },
      'OAuth app updated successfully',
    );
  }

  /** DELETE /api/v1/oauth-apps/:id */
  async delete(c: Context) {
    return this.respond(c, (s) => s.delete(this.id(c)), 'OAuth app deleted successfully');
  }

  /** POST /api/v1/oauth-apps/:id/rotate-secret */
  async rotateSecret(c: Context) {
    return this.respond(c, (s) => s.rotateSecret(this.id(c)), 'Client secret issued successfully');
  }
}
