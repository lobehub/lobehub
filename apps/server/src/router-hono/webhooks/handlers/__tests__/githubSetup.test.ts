// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScmIdentityModel, ScmInstallationModel } from '@/database/models/scm';
import { scmWebhookDeliveries, users } from '@/database/schemas';

import { githubSetup } from '../githubSetup';

const serverDB = await getTestDB();
const userId = 'scm-setup-user';

const mocks = vi.hoisted(() => ({
  consumeState: vi.fn(),
  issueClaim: vi.fn(),
  issueState: vi.fn(),
  scmEnv: { ENABLED_GITHUB_APP: true, ENABLED_GITHUB_APP_OAUTH: true },
  canAccessInstallation: vi.fn(),
  exchangeCode: vi.fn(),
  fetchInstallation: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => serverDB) }));
vi.mock('@/envs/scm', () => ({ scmEnv: mocks.scmEnv }));
vi.mock('@/auth', () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => undefined },
}));
vi.mock('@/server/services/scm/oauth/stateStore', () => ({
  consumeScmInstallState: mocks.consumeState,
  issueScmInstallClaim: mocks.issueClaim,
  issueScmInstallState: mocks.issueState,
}));
vi.mock('@/server/services/scm/github/app', () => ({
  buildGitHubAuthorizeUrl: (state: string) =>
    `https://github.com/login/oauth/authorize?client_id=cid&state=${state}`,
  exchangeGitHubUserCode: mocks.exchangeCode,
  fetchGitHubInstallation: mocks.fetchInstallation,
  userCanAccessInstallation: mocks.canAccessInstallation,
}));

const app = new Hono().get('/setup', githubSetup);
const setup = (query: Record<string, string>) =>
  app.request(`http://localhost/setup?${new URLSearchParams(query)}`);
const locationOf = (res: Response) => new URL(res.headers.get('location')!, 'http://localhost');
const queryOf = (res: Response) => Object.fromEntries(locationOf(res).searchParams);
const signedInAs = (id: string) => mocks.getSession.mockResolvedValue({ user: { id } });

const snapshot = {
  accountExternalId: '1',
  accountLogin: 'arvinxx',
  accountType: 'user' as const,
  installationId: '777',
  provider: 'github' as const,
  repositorySelection: 'selected' as const,
  repositories: [{ externalId: '9', fullName: 'arvinxx/sandbox' }],
};

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: 'scm-setup-other' }]);
  mocks.consumeState.mockResolvedValue(null);
  mocks.issueClaim.mockResolvedValue('claim-token');
  mocks.issueState.mockResolvedValue('authorize-state');
  signedInAs(userId);
  mocks.scmEnv.ENABLED_GITHUB_APP_OAUTH = true;
  mocks.fetchInstallation.mockResolvedValue(snapshot);
  mocks.canAccessInstallation.mockResolvedValue(true);
  mocks.exchangeCode.mockResolvedValue({
    accessToken: 'ghu_token',
    user: { externalId: '42', login: 'arvinxx' },
  });
});

afterEach(async () => {
  await serverDB.delete(scmWebhookDeliveries);
  await serverDB.delete(users);
  vi.clearAllMocks();
});

describe('githubSetup', () => {
  it('bounces to sign-in without a session, keeping the state unused', async () => {
    mocks.getSession.mockResolvedValue(null);

    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(res.status).toBe(302);
    // Relative, so a self-hosted server behind a proxy never sends its bind address.
    expect(res.headers.get('location')).toMatch(/^\/signin\?callbackUrl=/);
    // Coming back after sign-in replays the same query, so the state must survive.
    expect(mocks.consumeState).not.toHaveBeenCalled();
  });

  it('refuses a state that was issued to another LobeHub user', async () => {
    // A forwarded install link carries the sender's state; the browser that
    // finishes it belongs to someone else.
    mocks.consumeState.mockResolvedValue({ lobeUserId: 'scm-setup-other', ts: 1 });

    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(queryOf(res)).toEqual({ error: 'session_mismatch' });
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toBeNull();
  });

  it('binds the installation and identity on the code leg using the state user', async () => {
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });

    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location')!, 'http://localhost');
    expect(location.pathname).toBe('/settings/integrations/github');
    expect(Object.fromEntries(location.searchParams)).toEqual({
      account: 'arvinxx',
      installed: 'ok',
    });

    const installation = await ScmInstallationModel.findByProviderInstallationId(
      serverDB,
      'github',
      '777',
    );
    expect(installation).toMatchObject({
      installedByExternalLogin: 'arvinxx',
      repositories: snapshot.repositories,
      userId,
      workspaceId: null,
    });
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toMatchObject({
      externalLogin: 'arvinxx',
      userId,
    });
  });

  it('never binds or links without our state: a known own installation is refreshed, anything else needs proof and confirmation', async () => {
    // Unknown installation, no state: the code proves access but is never
    // linked as an identity, and nothing is bound until confirmed in the app.
    const first = await setup({
      code: 'forwarded-code',
      installation_id: '777',
      setup_action: 'install',
    });
    // The confirmation carries a single-use claim, never the raw id.
    expect(queryOf(first)).toEqual({ account: 'arvinxx', pending: 'claim-token' });
    expect(mocks.canAccessInstallation).toHaveBeenCalledWith('ghu_token', '777');
    expect(mocks.issueClaim).toHaveBeenCalledWith({
      installationId: '777',
      lobeUserId: userId,
      provider: 'github',
    });
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toBeNull();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();

    // Someone else's installation without a code: sent to authorize first,
    // never refreshed into their row.
    await ScmInstallationModel.bind(serverDB, { ...snapshot, userId: 'scm-setup-other' });
    mocks.issueClaim.mockClear();
    const theirs = await setup({ installation_id: '777', setup_action: 'update' });
    expect(theirs.headers.get('location')).toBe(
      'https://github.com/login/oauth/authorize?client_id=cid&state=authorize-state',
    );
    expect(mocks.issueState).toHaveBeenCalledWith({
      installationId: '777',
      lobeUserId: userId,
      pendingConfirmation: true,
    });
    expect(mocks.issueClaim).not.toHaveBeenCalled();
    expect(
      (await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'))
        ?.repositories,
    ).toEqual(snapshot.repositories);

    // The session user's own installation is refreshed from the API.
    await ScmInstallationModel.bind(serverDB, { ...snapshot, userId });
    mocks.fetchInstallation.mockResolvedValue({ ...snapshot, repositories: [] });
    const second = await setup({ installation_id: '777', setup_action: 'update' });
    expect(queryOf(second)).toEqual({ installed: 'updated' });
    const refreshed = await ScmInstallationModel.findByProviderInstallationId(
      serverDB,
      'github',
      '777',
    );
    expect(refreshed?.repositories).toEqual([]);
  });

  it('issues no claim, and names no account, for an installation the GitHub user cannot see', async () => {
    mocks.canAccessInstallation.mockResolvedValue(false);

    const res = await setup({ code: 'c', installation_id: '777', setup_action: 'install' });
    expect(queryOf(res)).toEqual({ error: 'installation_not_yours' });
    expect(mocks.issueClaim).not.toHaveBeenCalled();
    expect(mocks.fetchInstallation).not.toHaveBeenCalled();
  });

  it('turns a confirmed authorization of a github.com install into a pending claim', async () => {
    mocks.consumeState.mockResolvedValue({
      installationId: '777',
      lobeUserId: userId,
      pendingConfirmation: true,
      ts: 1,
    });

    // GitHub's authorization leg carries no installation_id.
    const res = await setup({ code: 'c', state: 'authorize-state' });
    expect(queryOf(res)).toEqual({ account: 'arvinxx', pending: 'claim-token' });
    expect(mocks.canAccessInstallation).toHaveBeenCalledWith('ghu_token', '777');
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toBeNull();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();
  });

  it('refuses to bind when the deployment cannot check access', async () => {
    mocks.scmEnv.ENABLED_GITHUB_APP_OAUTH = false;
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });

    // Without OAuth credentials nothing shows that this user can see the
    // installation, so the code is ignored and nothing is bound.
    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(queryOf(res)).toEqual({ error: 'authorization_required' });
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();

    // The stateless leg does not hand out a claim either.
    const stateless = await setup({ installation_id: '777', setup_action: 'install' });
    expect(queryOf(stateless)).toEqual({ error: 'authorization_required' });
    expect(mocks.issueClaim).not.toHaveBeenCalled();
  });

  it('still refreshes an installation the scope already holds when no code came back', async () => {
    mocks.scmEnv.ENABLED_GITHUB_APP_OAUTH = false;
    await ScmInstallationModel.bind(serverDB, { ...snapshot, userId });
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });
    mocks.fetchInstallation.mockResolvedValue({ ...snapshot, repositories: [] });

    const res = await setup({ installation_id: '777', setup_action: 'update', state: 's' });
    expect(queryOf(res)).toEqual({ account: 'arvinxx', installed: 'ok' });
    expect(
      (await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'))
        ?.repositories,
    ).toEqual([]);
  });

  it('sends a state without a code through authorization, then binds once access is shown', async () => {
    mocks.consumeState.mockResolvedValue({
      lobeUserId: userId,
      returnTo: '/settings/back',
      ts: 1,
      workspaceId: null,
    });

    const res = await setup({ installation_id: '777', setup_action: 'install', state: 's' });
    expect(res.headers.get('location')).toBe(
      'https://github.com/login/oauth/authorize?client_id=cid&state=authorize-state',
    );
    expect(mocks.issueState).toHaveBeenCalledWith({
      installationId: '777',
      lobeUserId: userId,
      pendingConfirmation: undefined,
      returnTo: '/settings/back',
      workspaceId: null,
    });
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();

    // Back from GitHub: the pinned installation wins over anything in the query.
    mocks.consumeState.mockResolvedValue({
      installationId: '777',
      lobeUserId: userId,
      returnTo: '/settings/back',
      ts: 1,
      workspaceId: null,
    });
    const back = await setup({ code: 'c', installation_id: '999', state: 'authorize-state' });
    expect(locationOf(back).pathname).toBe('/settings/back');
    expect(queryOf(back)).toEqual({ account: 'arvinxx', installed: 'ok' });
    expect(mocks.canAccessInstallation).toHaveBeenCalledWith('ghu_token', '777');
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toMatchObject({ installedByExternalLogin: 'arvinxx', userId });
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '999'),
    ).toBeNull();
  });

  it('stops after one authorization trip that came back without a code', async () => {
    mocks.consumeState.mockResolvedValue({ installationId: '777', lobeUserId: userId, ts: 1 });

    // e.g. the user declined: GitHub returns `error=access_denied&state=…`.
    const res = await setup({ error: 'access_denied', state: 'authorize-state' });
    expect(queryOf(res)).toEqual({ error: 'authorization_required' });
    expect(mocks.issueState).not.toHaveBeenCalled();
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();
  });

  it('needs proof of access to reconnect a revoked installation', async () => {
    await ScmInstallationModel.bind(serverDB, { ...snapshot, userId: 'scm-setup-other' });
    const row = await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777');
    await ScmInstallationModel.markRevoked(serverDB, row!.id);
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });

    // A revoked row is not this scope's to refresh: no code means no bind.
    const res = await setup({ installation_id: '777', setup_action: 'install', state: 's' });
    expect(res.headers.get('location')).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize/);

    mocks.canAccessInstallation.mockResolvedValue(false);
    const denied = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(queryOf(denied)).toEqual({ error: 'installation_not_yours' });
    const after = await ScmInstallationModel.findByProviderInstallationId(
      serverDB,
      'github',
      '777',
    );
    expect(after?.id).toBe(row?.id);
    expect(after?.userId).toBe('scm-setup-other');
  });

  it('only follows same-origin return destinations from the state', async () => {
    mocks.consumeState.mockResolvedValue({
      lobeUserId: userId,
      returnTo: 'https://evil.example/phish',
      ts: 1,
    });

    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(res.headers.get('location')).toMatch(/^\/settings\/integrations\/github(\?|$)/);
  });

  it('refuses an installation the authorizing GitHub user cannot see', async () => {
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });
    mocks.canAccessInstallation.mockResolvedValue(false);

    // A valid state of one's own plus a guessed installation id would
    // otherwise move someone else's installation into this scope.
    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(
      new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('error'),
    ).toBe('installation_not_yours');
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();
  });

  it('never rebinds an installation that is connected elsewhere', async () => {
    await serverDB.insert(users).values({ id: 'scm-setup-owner' });
    await ScmInstallationModel.bind(serverDB, { ...snapshot, userId: 'scm-setup-owner' });
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });

    const res = await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(
      new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('error'),
    ).toBe('installation_taken');
    expect(
      (await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'))?.userId,
    ).toBe('scm-setup-owner');
  });

  it('refuses to move a GitHub identity to a second LobeHub account', async () => {
    await serverDB.insert(users).values({ id: 'scm-setup-first' });
    signedInAs('scm-setup-first');
    mocks.consumeState.mockResolvedValue({ lobeUserId: 'scm-setup-first', ts: 1 });
    await setup({ code: 'c', installation_id: '777', state: 's' });
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toMatchObject({
      userId: 'scm-setup-first',
    });

    // The same GitHub account authorizing from another LobeHub account must
    // not carry the stored token across; the row keeps its owner.
    signedInAs(userId);
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });
    const res = await setup({ code: 'c', installation_id: '778', state: 's' });
    expect(
      new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('error'),
    ).toBe('identity_taken');
    expect(await ScmIdentityModel.findByExternalUser(serverDB, 'github', '42')).toMatchObject({
      userId: 'scm-setup-first',
    });
  });

  it('reports a failed code exchange instead of binding', async () => {
    mocks.consumeState.mockResolvedValue({ lobeUserId: userId, ts: 1 });
    mocks.exchangeCode.mockRejectedValue(new Error('bad_verification_code'));

    const res = await setup({ code: 'expired', installation_id: '777', state: 's' });
    expect(
      new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('error'),
    ).toBe('exchange_failed');
    expect(
      await ScmInstallationModel.findByProviderInstallationId(serverDB, 'github', '777'),
    ).toBeNull();
  });
});
