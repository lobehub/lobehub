import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import { readComposioAccounts } from '../../utils/composioAccounts';
import { ComposioAccountModel } from '../composioAccount';
import { ConnectorModel } from '../connector';
import { ConnectorLinkNameTakenError, ConnectorLinkNotFoundError } from '../connectorLink';
import { PluginModel } from '../plugin';

const db = await getTestDB();
const connectors = new ConnectorModel(db, 'alice');
const accounts = new ComposioAccountModel(db, 'alice');
const plugins = new PluginModel(db, 'alice');

const composio = {
  appSlug: 'GMAIL',
  authConfigId: 'ac_1',
  connectedAccountId: 'ca_first',
  linkedByUserId: 'alice',
  status: 'ACTIVE',
};

/** A connection as it was stored before connectors held several accounts. */
const create = async () => {
  await plugins.create({
    customParams: { composio },
    identifier: 'gmail',
    manifest: { api: [], identifier: 'gmail', meta: {} } as never,
    source: 'composio',
    type: 'plugin',
  });
  return connectors.create({
    identifier: 'gmail',
    metadata: { composio },
    name: 'Gmail',
    sourceType: 'marketplace',
    status: 'connected',
  });
};
const add = (id: string, connectedAccountId: string, name?: string) =>
  accounts.applyAuthorization(id, {
    authConfigId: 'ac_1',
    authorizerId: 'alice',
    connectedAccountId,
    profile: name ? { name } : undefined,
    target: { kind: 'new' },
  });
const stored = async (id: string) => {
  const row = await connectors.findById(id);
  return { accounts: readComposioAccounts(row?.metadata?.composio), row };
};
const projectedAccount = async () =>
  (await plugins.findById('gmail'))?.customParams?.composio?.connectedAccountId;

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: 'alice' }, { id: 'bob' }]);
});

describe('ComposioAccountModel', () => {
  it('adds accounts beside the existing one, which stays where older readers find it', async () => {
    const { id } = await create();
    const second = await add(id, 'ca_second', 'work@acme.com');
    await add(id, 'ca_third', 'work@acme.com');

    const { accounts: all, row } = await stored(id);
    expect(row?.metadata?.composio?.connectedAccountId).toBe('ca_first');
    expect(all.map(({ connectedAccountId, name }) => [connectedAccountId, name])).toEqual([
      ['ca_first', 'Default'],
      ['ca_second', 'work@acme.com'],
      ['ca_third', 'work@acme.com (2)'],
    ]);
    expect(second).toMatchObject({ linkId: all[1].linkId, outcome: 'created' });
    expect(new Set(all.map((account) => account.linkId)).size).toBe(3);
  });

  it('keeps both of two accounts connected at the same time, and one finished twice once', async () => {
    const { id } = await create();
    await Promise.all([add(id, 'ca_a'), add(id, 'ca_b'), add(id, 'ca_a')]);

    const { accounts: all } = await stored(id);
    expect(all.map((account) => account.connectedAccountId).sort()).toEqual([
      'ca_a',
      'ca_b',
      'ca_first',
    ]);
  });

  it('replaces an account signed in again, keeping its id and name', async () => {
    const { id } = await create();
    const { linkId } = await add(id, 'ca_old', 'Work');
    const result = await accounts.applyAuthorization(id, {
      authConfigId: 'ac_1',
      authorizerId: 'alice',
      connectedAccountId: 'ca_new',
      target: { kind: 'existing', linkId },
    });

    expect(result).toEqual({ linkId, outcome: 'reauthorized', replacedAccountId: 'ca_old' });
    expect((await stored(id)).accounts[1]).toMatchObject({
      connectedAccountId: 'ca_new',
      linkId,
      name: 'Work',
    });
  });

  it('promotes the next account, with its id and name, when the first is removed', async () => {
    const { id } = await create();
    const second = await add(id, 'ca_second', 'Work');

    expect(await accounts.remove(id, 'ca_first')).toBe('removed');
    const { accounts: all, row } = await stored(id);
    expect(all).toHaveLength(1);
    expect(row?.metadata?.composio).toMatchObject({
      connectedAccountId: 'ca_second',
      linkId: second.linkId,
      name: 'Work',
    });
    // Clients list the app from the projection, so it follows
    expect(await projectedAccount()).toBe('ca_second');

    expect(await accounts.remove(id, 'ca_second')).toBe('last');
    expect(await accounts.remove(id, 'ca_first')).toBe('missing');
    expect((await stored(id)).accounts).toHaveLength(1);
  });

  it('keeps the connection working when one of its accounts fails', async () => {
    const { id } = await create();
    await add(id, 'ca_second');

    expect(await connectors.markComposioConnectionUnavailable(id, 'ca_first')).toBe(true);
    const one = await stored(id);
    expect(one.row?.status).toBe('connected');
    expect(one.row?.metadata?.composio).toMatchObject({
      connectedAccountId: 'ca_second',
      status: 'ACTIVE',
    });
    expect(one.accounts.find((a) => a.connectedAccountId === 'ca_first')?.status).toBe('FAILED');

    await connectors.markComposioConnectionUnavailable(id, 'ca_second');
    expect((await stored(id)).row?.status).toBe('error');
    expect(await connectors.markComposioConnectionUnavailable(id, 'ca_unknown')).toBe(false);
  });

  it('renames an account and refuses a taken name or an unknown account', async () => {
    const { id } = await create();
    const { linkId } = await add(id, 'ca_second');
    await accounts.rename(id, linkId, 'Work');
    await expect(accounts.rename(id, linkId, 'Default')).rejects.toBeInstanceOf(
      ConnectorLinkNameTakenError,
    );
    await expect(accounts.rename(id, 'lnk_gone', 'X')).rejects.toBeInstanceOf(
      ConnectorLinkNotFoundError,
    );
    expect((await stored(id)).accounts[1].name).toBe('Work');
  });

  it("never reaches another user's connector", async () => {
    const { id } = await create();
    const bob = new ComposioAccountModel(db, 'bob');
    await expect(bob.remove(id, 'ca_first')).rejects.toBeInstanceOf(ConnectorLinkNotFoundError);
    expect(await bob.markUnavailable(id, 'ca_first')).toBe(false);
  });
});

describe('readers and writers that know one account', () => {
  it('keep the further accounts when the first is refreshed or replaced', async () => {
    const { id } = await create();
    const { linkId } = await add(id, 'ca_second', 'Work');

    await connectors.update(id, { metadata: { composio } });
    await connectors.update(id, {
      metadata: { composio: { ...composio, connectedAccountId: 'ca_relinked' } },
    });
    expect((await stored(id)).accounts.map((a) => a.connectedAccountId)).toEqual([
      'ca_relinked',
      'ca_second',
    ]);

    // Refreshing a further account by its id updates it in place
    await connectors.update(id, {
      metadata: { composio: { ...composio, connectedAccountId: 'ca_second', status: 'FAILED' } },
    });
    expect((await stored(id)).accounts[1]).toMatchObject({
      linkId,
      name: 'Work',
      status: 'FAILED',
    });
  });

  it('do not undo an account change with a block they read before it', async () => {
    const { id } = await create();
    await add(id, 'ca_second');
    const stale = (await connectors.findById(id))!;
    await accounts.remove(id, 'ca_first');

    await connectors.update(id, { metadata: { ...stale.metadata, description: 'edited' } });
    const { accounts: all, row } = await stored(id);
    expect(all.map((a) => a.connectedAccountId)).toEqual(['ca_second']);
    expect(row?.metadata?.description).toBe('edited');
  });

  it('find the connector by any of its accounts', async () => {
    const { id } = await create();
    await add(id, 'ca_second');

    expect((await connectors.queryComposioAccountHolders('ca_second')).map((r) => r.id)).toEqual([
      id,
    ]);
    expect((await connectors.findManageableByIdentifier('gmail', undefined, 'ca_second'))?.id).toBe(
      id,
    );
    const references = await connectors.queryComposioReferencesByIdentifiers(['gmail']);
    expect(references.map((r) => r.composio?.connectedAccountId)).toEqual([
      'ca_first',
      'ca_second',
    ]);
    expect(
      await connectors.pickLegacyComposioMirrors([
        { connectedAccountId: 'ca_second', identifier: 'gmail', ownerUserId: 'alice' },
      ]),
    ).toEqual([]);
  });
});
