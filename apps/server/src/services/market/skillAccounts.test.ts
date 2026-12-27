import type { MarketSDK } from '@lobehub/market-sdk';
import { describe, expect, it, vi } from 'vitest';

import { ConnectorLinkSelectionError } from '@/server/services/connector/linkSelection';

import {
  accountSelectionFailure,
  authorizeSkillAccount,
  callSkillTool,
  omitAccountArg,
  pickDefaultConnections,
  revokeSkillAccount,
  supportsSeveralAccounts,
  toConnectionId,
  toSkillAccounts,
  withSkillAccounts,
} from './skillAccounts';

const connection = (id: number, fields: Record<string, unknown> = {}) =>
  ({ id, providerId: 'github', providerUsername: `user-${id}`, ...fields }) as never;

const several = [connection(12, { isDefault: false }), connection(7, { isDefault: true })];

const market = (response?: unknown) => {
  const request = vi.fn().mockResolvedValue(response);
  const callTool = vi.fn().mockResolvedValue({ data: 'ok', success: true });
  const authorize = vi.fn().mockResolvedValue({ authorize_url: 'https://market' });
  return {
    authorize,
    callTool,
    request,
    sdk: { connect: { authorize, request }, skills: { callTool } } as unknown as MarketSDK,
  };
};

const manifest = {
  api: [{ description: '', name: 'run', parameters: { properties: {}, type: 'object' } }],
} as unknown as Parameters<typeof withSkillAccounts>[0];

describe('accounts of a provider', () => {
  it('lists the default first and tells repeated names apart', () => {
    expect(
      toSkillAccounts(
        [
          connection(12, { isDefault: false, providerUsername: 'same' }),
          connection(7, { isDefault: true, lastAuthorizationId: 'a1', providerUsername: 'same' }),
          connection(3, { providerId: 'linear' }),
        ],
        'github',
      ),
    ).toEqual([
      { id: 'lnk_market_7', lastAuthorizationId: 'a1', name: 'same (7)' },
      { id: 'lnk_market_12', lastAuthorizationId: undefined, name: 'same (12)' },
    ]);
  });

  it('keeps one connection per provider, and all of an older Market', () => {
    expect(pickDefaultConnections(several)).toEqual([several[1]]);
    expect(pickDefaultConnections([connection(7)])).toHaveLength(1);
  });

  it('reads only its own account ids', () => {
    expect(toConnectionId('lnk_market_7')).toBe(7);
    for (const id of ['7', 'lnk_7', 'lnk_market_', 'lnk_market_0', 'lnk_market_7/../8'])
      expect(toConnectionId(id)).toBeUndefined();
  });
});

describe('withSkillAccounts', () => {
  it('leaves the tools of a single account as they are', () => {
    expect(withSkillAccounts(manifest, toSkillAccounts([connection(7)], 'github'))).toBe(manifest);
  });

  it('asks each tool for the account', () => {
    const result = withSkillAccounts(manifest, toSkillAccounts(several, 'github'));
    expect(result.accountParam).toBe('link_id');
    expect(result.api[0].parameters).toMatchObject({ required: ['link_id'] });
    expect(JSON.stringify(result.api)).toContain('user-12');
  });

  it('keeps the names from a share visitor', () => {
    const result = withSkillAccounts(manifest, toSkillAccounts(several, 'github'), {
      isShareVisitor: true,
    });
    expect(JSON.stringify(result.api)).toContain('Account 2');
    expect(JSON.stringify(result.api)).not.toContain('user-');
  });
});

describe('callSkillTool', () => {
  it('sends the selected account and drops the selector', async () => {
    const { callTool, request, sdk } = market({ connections: several });
    await callSkillTool(sdk, 'github', {
      args: { link_id: 'lnk_market_12', q: 1 },
      tool: 'run',
      topicId: 't',
    });
    expect(request).toHaveBeenCalledWith('/connect/connections?all=true', {
      signal: expect.any(AbortSignal),
    });
    expect(callTool).toHaveBeenCalledWith('github', {
      args: { q: 1 },
      connectionId: 12,
      tool: 'run',
      topicId: 't',
    });
  });

  it.each([
    ['none is named', {}],
    ['the named one is gone', { link_id: 'lnk_market_99' }],
  ])('refuses when several are connected and %s', async (_, args) => {
    const { callTool, sdk } = market({ connections: several });
    await expect(callSkillTool(sdk, 'github', { args, tool: 'run' })).rejects.toThrow(
      ConnectorLinkSelectionError,
    );
    expect(callTool).not.toHaveBeenCalled();
  });

  it('refuses a named account that is gone although one other is left', async () => {
    const { callTool, sdk } = market({ connections: [connection(7)] });
    await expect(
      callSkillTool(sdk, 'github', { args: { link_id: 'lnk_market_12' }, tool: 'run' }),
    ).rejects.toThrow(ConnectorLinkSelectionError);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('does not name the accounts to a share visitor', async () => {
    const { sdk } = market({ connections: several });
    const error = await callSkillTool(sdk, 'github', { isShareVisitor: true, tool: 'run' }).catch(
      (e) => e,
    );
    expect(error.message).toContain('Account 1');
    expect(error.message).not.toContain('user-');
  });

  it('calls a single account as before, keeping an argument of the tool', async () => {
    const { callTool, sdk } = market({ connections: [connection(7)] });
    await callSkillTool(sdk, 'github', { args: { link_id: 'own' }, tool: 'run', topicId: 't' });
    expect(callTool).toHaveBeenCalledWith('github', {
      args: { link_id: 'own' },
      tool: 'run',
      topicId: 't',
    });
  });

  it('needs no lookup when the tools offered no choice', async () => {
    const { callTool, request, sdk } = market();
    await callSkillTool(sdk, 'github', { args: { q: 1 }, offeredAccounts: false, tool: 'run' });
    await callSkillTool(sdk, 'github', { args: { q: 1 }, manifest: {}, tool: 'run' });
    expect(request).not.toHaveBeenCalled();
    expect(callTool).toHaveBeenCalledWith('github', {
      args: { q: 1 },
      tool: 'run',
      topicId: undefined,
    });
  });

  it('fails when the accounts cannot be read', async () => {
    const { callTool, request, sdk } = market();
    request.mockRejectedValue(new Error('down'));
    await expect(callSkillTool(sdk, 'github', { tool: 'run' })).rejects.toThrow('down');
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe('account management', () => {
  it.each([
    [{ id: 'github', multipleConnections: true }, true],
    [{ id: 'github', multipleConnections: false }, false],
    [{ id: 'github' }, false],
    [{ id: 'linear', multipleConnections: true }, false],
  ])('reads support from %o', async (provider, expected) => {
    const { request, sdk } = market({ providers: [provider] });
    await expect(supportsSeveralAccounts(sdk.connect, 'github')).resolves.toBe(expected);
    expect(request).toHaveBeenCalledWith('/connect/providers', undefined);
  });

  it('adds an account, or names the one to sign in to again', async () => {
    const { authorize, sdk } = market();
    await authorizeSkillAccount(sdk.connect, 'github', { redirectUri: 'https://app' });
    await authorizeSkillAccount(sdk.connect, 'github', { connectionId: 7 });
    expect(authorize.mock.calls).toEqual([
      ['github', { add_connection: true, redirect_uri: 'https://app' }],
      ['github', { connection_id: 7, redirect_uri: undefined }],
    ]);
  });

  it('removes one account on a route an older Market does not have', async () => {
    const { request, sdk } = market();
    await revokeSkillAccount(sdk.connect, 'github', 7);
    expect(request).toHaveBeenCalledWith('/connect/github/connections/7', { method: 'DELETE' });
  });
});

it('keeps the selector out of a record of the call', () => {
  expect(omitAccountArg({ link_id: 'lnk_market_7', q: 1 })).toEqual({ q: 1 });
  expect(omitAccountArg({ link_id: 'own' })).toEqual({ link_id: 'own' });
});

it('answers only a selection error', () => {
  expect(accountSelectionFailure(new Error('x'))).toBeUndefined();
  expect(accountSelectionFailure(new ConnectorLinkSelectionError('pick'))).toMatchObject({
    content: 'pick',
    success: false,
  });
});
