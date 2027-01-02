import { parseCodexAccountIdentity } from '@lobechat/heterogeneous-agents/quota-sampler/identity';
import type { AgentRunChatGPTTokensSecret, CodexHostedLoginAccount } from '@lobechat/types';
import debug from 'debug';
import { ChatGPTProviderCard } from 'model-bank/modelProviders';

import type { SafeAccount } from '@/database/models/agentQuota';
import { HostedAgentLoginModel } from '@/database/models/hostedAgentLogin';
import type { LobeChatDatabase } from '@/database/type';
import { type QuotaAccountCredentials, QuotaAccountStatus } from '@/database/types/agentQuota';
import {
  type DeviceCodeResponse,
  OAuthInvalidGrantError,
  parseJwtExpiry,
  type PollStatus,
} from '@/server/services/oauthDeviceFlow';
import { ChatGPTOAuthService } from '@/server/services/oauthDeviceFlow/providers/chatGPT';

const log = debug('lobe-server:codex-hosted-login');

const OAUTH_CONFIG = ChatGPTProviderCard.settings.oauthDeviceFlow!;
const REVOKE_ENDPOINT = new URL('/oauth/revoke', OAUTH_CONFIG.tokenEndpoint).href;

/**
 * Codex cannot renew the token it is handed, so a run starts with at least this much left. OpenAI
 * issues them for ten days, and an earlier one keeps working after a refresh.
 */
const MIN_TOKEN_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;

/** Below this a token is too close to its end to start a run on, whatever the refresh said. */
const UNUSABLE_TOKEN_LIFETIME_MS = 10 * 60 * 1000;

/** When neither the response nor the token says when it ends. */
const DEFAULT_TOKEN_TTL_MS = 60 * 60 * 1000;

/** The kept login no longer works; only signing in again helps. */
export class CodexHostedLoginExpiredError extends Error {
  constructor() {
    super('Your Codex login has expired. Sign in to Codex again.');
    this.name = 'CodexHostedLoginExpiredError';
  }
}

const lifetimeLeft = (credentials: QuotaAccountCredentials) =>
  (credentials.expiresAt ?? 0) - Date.now();

const expiryOf = (tokens: { accessToken: string; expiresIn?: number }): number =>
  tokens.expiresIn
    ? Date.now() + tokens.expiresIn * 1000
    : (parseJwtExpiry(tokens.accessToken) ?? Date.now() + DEFAULT_TOKEN_TTL_MS);

const toAccountView = (account: SafeAccount): CodexHostedLoginAccount => ({
  email: account.email,
  expired: account.status === QuotaAccountStatus.expired,
  externalAccountId: account.externalAccountId,
  id: account.id,
  planTier: account.planTier,
});

/**
 * The ChatGPT login LobeHub keeps for one person's Codex runs on cloud computers. The refresh
 * token stays here: a run is only handed an access token.
 */
export class CodexHostedLoginService {
  private readonly model: HostedAgentLoginModel;
  private readonly oauth: ChatGPTOAuthService;

  constructor(db: LobeChatDatabase, userId: string, oauth = new ChatGPTOAuthService()) {
    this.model = new HostedAgentLoginModel(db, userId, 'codex');
    this.oauth = oauth;
  }

  /** The account signed in, or `undefined`. Never carries a token. */
  getAccount = async (): Promise<CodexHostedLoginAccount | undefined> => {
    const account = await this.model.find();
    return account?.enabled ? toAccountView(account) : undefined;
  };

  /** Whether the login is kept on this account, also while the person has it turned off. */
  isKeptOn = async (accountId: string): Promise<boolean> =>
    (await this.model.find())?.id === accountId;

  start = async (): Promise<DeviceCodeResponse> => this.oauth.initiateDeviceCode(OAUTH_CONFIG);

  poll = async (
    deviceCode: string,
  ): Promise<{ account?: CodexHostedLoginAccount; status: PollStatus }> => {
    const { status, tokens } = await this.oauth.pollForToken(OAUTH_CONFIG, deviceCode);
    if (status !== 'success' || !tokens) return { status };

    const identity = parseCodexAccountIdentity(
      JSON.stringify({ tokens: { account_id: tokens.accountId, id_token: tokens.idToken } }),
    );
    if (!identity?.externalAccountId || !tokens.accountId || !tokens.refreshToken)
      throw new Error('The ChatGPT login is missing its account or refresh token');

    const { account, replaced } = await this.model.save(
      { ...identity, externalAccountId: identity.externalAccountId },
      {
        accessToken: tokens.accessToken,
        accountId: tokens.accountId,
        expiresAt: expiryOf(tokens),
        refreshToken: tokens.refreshToken,
        scope: tokens.scope,
      },
    );
    await this.revoke(replaced);
    return { account: toAccountView(account), status };
  };

  signOut = async (): Promise<void> => {
    await this.revoke(await this.model.remove());
  };

  /**
   * What a run is handed: the access token, refreshed first when it is getting old. `undefined`
   * when the person has no login here; throws `CodexHostedLoginExpiredError` when they had one.
   */
  issueRunSecret = async (): Promise<AgentRunChatGPTTokensSecret | undefined> => {
    const current = await this.model.find();
    if (!current?.enabled) return;

    const login = await this.model.withCredentials(async ({ account, credentials }) => {
      // Read under the lock: another server may have just refreshed it.
      if (account.status === QuotaAccountStatus.expired) return;
      if (lifetimeLeft(credentials) > MIN_TOKEN_LIFETIME_MS) return;
      if (!credentials.refreshToken) return;
      try {
        const tokens = await this.oauth.refreshAccessToken(OAUTH_CONFIG, credentials.refreshToken);
        return {
          credentials: {
            ...credentials,
            accessToken: tokens.accessToken,
            expiresAt: expiryOf(tokens),
            refreshToken: tokens.refreshToken ?? credentials.refreshToken,
          },
        };
      } catch (error) {
        if (error instanceof OAuthInvalidGrantError) return { expired: true };
        // An outage at the provider: the token in hand may well still work.
        log('refresh failed: %O', error);
        return;
      }
    });
    if (!login) return;

    const { account, credentials } = login;
    if (!credentials.accountId || lifetimeLeft(credentials) <= UNUSABLE_TOKEN_LIFETIME_MS)
      throw new CodexHostedLoginExpiredError();
    return {
      accountId: credentials.accountId,
      expiresAt: new Date(credentials.expiresAt!).toISOString(),
      ...(account.planTier && { planType: account.planTier }),
      token: credentials.accessToken,
      type: 'chatgpt-auth-tokens',
    };
  };

  /** Best effort: the login is already gone here, so a failure must not fail the sign-out. */
  private revoke = async (logins: QuotaAccountCredentials[]): Promise<void> => {
    await Promise.all(
      logins.map(async ({ refreshToken }) => {
        if (!refreshToken) return;
        try {
          const response = await fetch(REVOKE_ENDPOINT, {
            body: new URLSearchParams({
              client_id: OAUTH_CONFIG.clientId,
              token: refreshToken,
              token_type_hint: 'refresh_token',
            }),
            method: 'POST',
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) log('revoke answered %d', response.status);
        } catch (error) {
          log('revoke failed: %O', error);
        }
      }),
    );
  };
}
