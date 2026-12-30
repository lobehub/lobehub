import { describe, expect, it } from 'vitest';

import {
  parseClaudeAccountIdentity,
  parseClaudeCredentialPlan,
  parseCodexAccountIdentity,
} from './identity';

describe('identity parsing', () => {
  it('parses Claude ~/.claude.json oauthAccount', () => {
    const id = parseClaudeAccountIdentity(
      JSON.stringify({
        oauthAccount: {
          accountUuid: '687dc4eb-2aad-45fc-92be-402acbe51661',
          displayName: 'Arvin',
          emailAddress: 'a@example.com',
          organizationRateLimitTier: 'default_claude_max_20x',
          organizationType: 'claude_max',
          organizationUuid: 'org-1',
        },
      }),
    );
    expect(id).toEqual({
      displayName: 'Arvin',
      email: 'a@example.com',
      externalAccountId: '687dc4eb-2aad-45fc-92be-402acbe51661',
      organizationId: 'org-1',
      planTier: 'max',
      rateLimitTier: 'default_claude_max_20x',
    });
  });

  it('returns null without an account uuid', () => {
    expect(parseClaudeAccountIdentity('{}')).toBeNull();
    expect(parseClaudeAccountIdentity('not json')).toBeNull();
  });

  it('reads plan hints from the credential blob', () => {
    const plan = parseClaudeCredentialPlan(
      JSON.stringify({
        claudeAiOauth: {
          expiresAt: 123,
          rateLimitTier: 'default_claude_max_20x',
          subscriptionType: 'max',
        },
      }),
    );
    expect(plan).toEqual({
      expiresAt: 123,
      planTier: 'max',
      rateLimitTier: 'default_claude_max_20x',
    });
  });

  it('parses Codex auth.json + id_token claims', () => {
    const claims = {
      'email': 'a@example.com',
      'https://api.openai.com/auth': { chatgpt_account_id: 'acc-x', chatgpt_plan_type: 'pro' },
    };
    const b64 = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const idToken = `h.${b64}.s`;
    const id = parseCodexAccountIdentity(
      JSON.stringify({ tokens: { account_id: 'acc-x', id_token: idToken } }),
    );
    expect(id).toEqual({ email: 'a@example.com', externalAccountId: 'acc-x', planTier: 'pro' });
  });

  describe('Codex workspace plans', () => {
    const authJson = (auth: Record<string, unknown>, accountId = 'ws-1') =>
      JSON.stringify({
        tokens: {
          account_id: accountId,
          id_token: `h.${Buffer.from(
            JSON.stringify({ 'email': 'seat@example.com', 'https://api.openai.com/auth': auth }),
          ).toString('base64url')}.s`,
        },
      });

    it('keys a Team seat by its member id, not the shared workspace id', () => {
      const seat = (memberId: string) =>
        parseCodexAccountIdentity(
          authJson({
            chatgpt_account_id: 'ws-1',
            chatgpt_account_user_id: memberId,
            chatgpt_plan_type: 'team',
            chatgpt_user_id: 'user-a',
          }),
        );

      expect(seat('user-a__ws-1')).toEqual({
        email: 'seat@example.com',
        externalAccountId: 'user-a__ws-1',
        organizationId: 'ws-1',
        planTier: 'team',
      });
      // Two seats of one workspace stay two accounts.
      expect(seat('user-b__ws-1')?.externalAccountId).toBe('user-b__ws-1');
    });

    it('derives the seat from the user id when the token has no member id', () => {
      expect(
        parseCodexAccountIdentity(
          authJson({ chatgpt_account_id: 'ws-1', chatgpt_plan_type: 'business', user_id: 'u-9' }),
        ),
      ).toMatchObject({ externalAccountId: 'u-9__ws-1', organizationId: 'ws-1' });
    });

    it('ignores a member id issued for another workspace', () => {
      expect(
        parseCodexAccountIdentity(
          authJson({
            chatgpt_account_id: 'ws-other',
            chatgpt_account_user_id: 'user-a__ws-other',
            chatgpt_plan_type: 'enterprise',
            chatgpt_user_id: 'user-a',
          }),
        ),
      ).toMatchObject({ externalAccountId: 'user-a__ws-1', organizationId: 'ws-1' });
    });

    it('keeps a personal plan keyed by its account id', () => {
      expect(
        parseCodexAccountIdentity(
          authJson(
            {
              chatgpt_account_id: 'acc-p',
              chatgpt_account_user_id: 'user-a__acc-p',
              chatgpt_plan_type: 'plus',
              chatgpt_user_id: 'user-a',
            },
            'acc-p',
          ),
        ),
      ).toEqual({ email: 'seat@example.com', externalAccountId: 'acc-p', planTier: 'plus' });
    });
  });

  it('returns null for empty codex auth', () => {
    expect(parseCodexAccountIdentity('{}')).toBeNull();
  });
});
