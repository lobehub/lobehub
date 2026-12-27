// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { ConnectorModel } from '@/database/models/connector';
import { PluginModel } from '@/database/models/plugin';
import { users } from '@/database/schemas';
import {
  abandonComposioAccountFlow,
  finishComposioAccountFlow,
} from '@/server/services/composio/accounts';
import type { ComposioAccountFlow } from '@/server/services/redis/connectorOAuth';

import {
  deleteConnectorEntirely,
  removeComposioAccount,
  removeComposioLink,
} from '../_helpers/deleteConnector';
import { composioRouter } from '../composio';
import { connectorRouter } from '../connector';

const composio = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  link: vi.fn(),
  tools: vi.fn(),
}));
vi.mock('@/libs/composio', () => ({
  getComposioClient: () => ({
    authConfigs: { list: async () => ({ items: [{ id: 'ac_1', toolkit: { slug: 'gmail' } }] }) },
    connectedAccounts: composio,
    tools: { getRawComposioTools: composio.tools },
  }),
  isComposioClientAvailable: () => true,
}));
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: {
    initWithEnvKey: async () => ({
      decrypt: async (s: string) => ({ plaintext: s }),
      encrypt: async (s: string) => s,
    }),
  },
}));
const store = vi.hoisted(() => ({ completions: new Map(), flows: new Map() }));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    connectorOAuth: {
      deleteComposioFlow: async (id: string) => store.flows.delete(id),
      readCompletion: async (id: string) => store.completions.get(id) ?? null,
      readComposioFlow: async (id: string) => store.flows.get(id) ?? null,
      saveComposioFlow: async (id: string, flow: unknown) => void store.flows.set(id, flow),
      saveCompletion: async (id: string, value: unknown) => {
        store.completions.set(id, value);
        return true;
      },
    },
  },
}));

const db = await getTestDB();
const model = new ConnectorModel(db, 'owner');
const ctx = { serverDB: db, userId: 'owner' } as never;
const caller = connectorRouter.createCaller(ctx);
const helperCtx = {
  connectorModel: model,
  pluginModel: new PluginModel(db, 'owner'),
  serverDB: db,
  userId: 'owner',
};
const composioCaller = composioRouter.createCaller(ctx);

const create = () =>
  model.create({
    identifier: 'gmail',
    metadata: {
      composio: {
        appSlug: 'gmail',
        authConfigId: 'ac_1',
        connectedAccountId: 'ca_1',
        linkedByUserId: 'owner',
        status: 'ACTIVE',
      },
    },
    name: 'Gmail',
    sourceType: 'marketplace',
    status: 'connected',
  });
const accountsOf = async (id: string) =>
  (await caller.list())
    .find((c) => c.id === id)
    ?.links?.map((link) => [link.name, 'status' in link && link.status]);
/** Finish a flow as the callback page does, then ask for its outcome. */
const finish = async (flowId: string) => {
  const flow = store.flows.get(flowId);
  if (flow) await finishComposioAccountFlow(db, flowId, flow);
  return caller.oauthResult({ flowId });
};
/** Connect a further account to the end. */
const connect = async (id: string, accountId: string, displayName?: string) => {
  composio.link.mockResolvedValueOnce({ id: accountId, redirectUrl: 'https://composio.example' });
  composio.get.mockResolvedValue({ state: { val: { displayName } }, status: 'ACTIVE' });
  const { flowId } = await caller.startOAuth({ id, link: { mode: 'add' } });
  return finish(flowId!);
};

beforeEach(async () => {
  vi.clearAllMocks();
  store.completions.clear();
  store.flows.clear();
  vi.stubEnv('APP_URL', 'https://app.example.com');
  await db.delete(users);
  await db.insert(users).values([{ fullName: 'Owner', id: 'owner' }, { id: 'other' }]);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.delete(users);
});

describe('accounts of a Composio connector', () => {
  it('lists the account of a connection made before there could be several', async () => {
    const { id } = await create();
    const row = (await caller.list()).find((c) => c.id === id);
    expect(row).toMatchObject({
      authKind: 'oauth2',
      links: [{ authorizedByName: 'Owner', id: `lnk_${id}`, name: 'Default' }],
    });
  });

  it('leaves the connector alone until the sign-in finished', async () => {
    const { id } = await create();
    composio.link.mockResolvedValue({ id: 'ca_2', redirectUrl: 'https://composio.example/s' });
    composio.get.mockResolvedValue({ status: 'INITIATED' });

    const started = await caller.startOAuth({ id, link: { mode: 'add' } });
    // What the desktop window checks: a state it can wait for, and our own callback
    const start = new URL(started.authorizationUrl);
    expect(start.searchParams.get('state')).toBe(started.flowId);
    expect(started.callbackUrl).toMatch(/\/oauth\/connector\/callback$/);
    const [userId, authConfigId, options] = composio.link.mock.calls[0];
    expect([userId, authConfigId, options.allowMultiple]).toEqual(['owner', 'ac_1', true]);
    expect(options.callbackUrl).toBe(`${started.callbackUrl}?state=${started.flowId}`);

    await expect(caller.oauthResult({ flowId: started.flowId! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await accountsOf(id)).toEqual([['Default', 'connected']]);
    expect((await model.findById(id))?.status).toBe('connected');
  });

  it('adds the account once Composio connected it, named after it', async () => {
    const { id } = await create();
    expect(await connect(id, 'ca_2', 'work@acme.com')).toMatchObject({ outcome: 'created' });
    expect(await accountsOf(id)).toEqual([
      ['Default', 'connected'],
      ['work@acme.com', 'connected'],
    ]);
  });

  it('never stores an account because Composio reports it connected', async () => {
    const { id } = await create();
    composio.link.mockResolvedValue({ id: 'ca_2', redirectUrl: 'https://composio.example' });
    composio.get.mockResolvedValue({ status: 'ACTIVE' });
    const { flowId } = await caller.startOAuth({ id, link: { mode: 'add' } });

    // Whoever signed in at Composio, only the callback page knows who they are
    await expect(caller.oauthResult({ flowId: flowId! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await accountsOf(id)).toHaveLength(1);

    const flow = store.flows.get(flowId!);
    await abandonComposioAccountFlow(db, flowId!, flow);
    expect(composio.delete.mock.calls).toEqual([['ca_2']]);
    await expect(finish(flowId!)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await accountsOf(id)).toHaveLength(1);
  });

  it('does not bring back a removed account when a second callback runs late', async () => {
    const { id } = await create();
    composio.link.mockResolvedValue({ id: 'ca_2', redirectUrl: 'https://composio.example' });
    composio.get.mockResolvedValue({ status: 'ACTIVE' });
    const { flowId } = await caller.startOAuth({ id, link: { mode: 'add' } });
    const flow = store.flows.get(flowId!);
    const first = await finishComposioAccountFlow(db, flowId!, flow);
    if (first.status !== 'finished') throw new Error('not finished');
    await removeComposioLink(helperCtx, id, first.linkId);

    expect(await finishComposioAccountFlow(db, flowId!, flow)).toEqual(first);
    expect(await accountsOf(id)).toHaveLength(1);
  });

  it("does not tell another user a flow's outcome", async () => {
    const { id } = await create();
    composio.link.mockResolvedValue({ id: 'ca_2', redirectUrl: 'https://composio.example' });
    composio.get.mockResolvedValue({ status: 'ACTIVE' });
    const { flowId } = await caller.startOAuth({ id, link: { mode: 'add' } });
    await finish(flowId!);

    const other = connectorRouter.createCaller({ serverDB: db, userId: 'other' } as never);
    await expect(other.oauthResult({ flowId: flowId! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('removes an account signed in again while it was being removed', async () => {
    const { id } = await create();
    await connect(id, 'ca_2', 'Work');
    const accounts = model.getComposioAccountModel();
    const { remove } = accounts;
    let signedIn = false;
    accounts.remove = async (...args) => {
      if (!signedIn)
        await accounts.applyAuthorization(id, {
          authConfigId: 'ac_1',
          authorizerId: 'owner',
          connectedAccountId: 'ca_new',
          target: { kind: 'existing', linkId: `lnk_${id}` },
        });
      signedIn = true;
      return remove(...args);
    };
    const connectorModel = Object.create(model, {
      getComposioAccountModel: { value: () => accounts },
    });
    await removeComposioLink({ ...helperCtx, connectorModel }, id, `lnk_${id}`);

    expect(composio.delete.mock.calls).toEqual([['ca_new']]);
    expect(await accountsOf(id)).toEqual([['Work', 'connected']]);
  });

  it('signs the chosen account in again and drops its old authorization', async () => {
    const { id } = await create();
    await connect(id, 'ca_2', 'Work');
    composio.link.mockResolvedValue({ id: 'ca_new', redirectUrl: 'https://composio.example' });
    const { flowId } = await caller.startOAuth({
      id,
      link: { linkId: `lnk_${id}`, mode: 'reauthorize' },
    });
    expect(await finish(flowId!)).toEqual({
      linkId: `lnk_${id}`,
      outcome: 'reauthorized',
    });
    expect(composio.delete.mock.calls).toEqual([['ca_1']]);
    expect((await model.queryComposioAccountHolders('ca_new')).map((r) => r.id)).toEqual([id]);
  });

  it('drops the new authorization when the connector is gone by then', async () => {
    const { id } = await create();
    composio.link.mockResolvedValue({ id: 'ca_2', redirectUrl: 'https://composio.example' });
    composio.get.mockResolvedValue({ status: 'ACTIVE' });
    const { flowId } = await caller.startOAuth({ id, link: { mode: 'add' } });
    await model.delete(id);

    await expect(finish(flowId!)).rejects.toThrow();
    expect(composio.delete).toHaveBeenCalledWith('ca_2');
    expect((store.flows as Map<string, ComposioAccountFlow>).size).toBe(0);
  });

  it('removes one account at Composio too, and the app with the last one', async () => {
    const { id } = await create();
    const { linkId } = await connect(id, 'ca_2', 'Work');

    await caller.deleteLink({ id, linkId: `lnk_${id}` });
    expect(composio.delete.mock.calls).toEqual([['ca_1']]);
    expect(await accountsOf(id)).toEqual([['Work', 'connected']]);

    await caller.deleteLink({ id, linkId });
    expect(composio.delete.mock.calls).toEqual([['ca_1'], ['ca_2']]);
    expect(await model.findById(id)).toBeNull();
  });

  it('removes every account with the connector', async () => {
    const { id } = await create();
    await connect(id, 'ca_2');
    await caller.delete({ id });
    expect(composio.delete.mock.calls.flat().sort()).toEqual(['ca_1', 'ca_2']);
  });

  it('removes just the account an older client names, and all when asked to', async () => {
    const { id } = await create();
    await connect(id, 'ca_2', 'Work');
    await connect(id, 'ca_3', 'Home');

    await composioCaller.deleteConnection({ connectedAccountId: 'ca_1', identifier: 'gmail' });
    expect(composio.delete.mock.calls).toEqual([['ca_1']]);
    expect(await accountsOf(id)).toEqual([
      ['Work', 'connected'],
      ['Home', 'connected'],
    ]);

    await composioCaller.deleteConnection({
      allAccounts: true,
      connectedAccountId: 'ca_2',
      identifier: 'gmail',
    });
    expect(composio.delete.mock.calls.flat()).toEqual(['ca_1', 'ca_2', 'ca_3']);
    expect(await model.findById(id)).toBeNull();
  });

  it('keeps the other account when one is removed twice at once', async () => {
    const { id } = await create();
    await connect(id, 'ca_2', 'Work');
    // Both requests read the row before either removed the account
    const row = (await model.findById(id))!;
    await removeComposioAccount(helperCtx, row, 'ca_1');
    await removeComposioAccount(helperCtx, row, 'ca_1');

    expect(composio.delete.mock.calls).toEqual([['ca_1']]);
    expect(await accountsOf(id)).toEqual([['Work', 'connected']]);

    // Nor does it fail when the whole connector went meanwhile
    await model.delete(id);
    await removeComposioAccount(helperCtx, row, 'ca_2');
  });

  /** The model, with an account connected right before the row is deleted. */
  const racing = (id: string) => {
    const accounts = model.getComposioAccountModel();
    const { deleteWithAccounts } = accounts;
    let connected = false;
    accounts.deleteWithAccounts = async (...args) => {
      if (!connected) await connect(id, 'ca_2', 'Work');
      connected = true;
      return deleteWithAccounts(...args);
    };
    return Object.create(model, { getComposioAccountModel: { value: () => accounts } });
  };

  it('keeps an account connected while the last one was being removed', async () => {
    const { id } = await create();
    await removeComposioAccount(
      { ...helperCtx, connectorModel: racing(id) },
      (await model.findById(id))!,
      'ca_1',
    );

    expect(composio.delete.mock.calls).toEqual([['ca_1']]);
    expect(await accountsOf(id)).toEqual([['Work', 'connected']]);
  });

  it('removes an account connected while the whole connector was being removed', async () => {
    const { id } = await create();
    await deleteConnectorEntirely(
      { ...helperCtx, connectorModel: racing(id) },
      (await model.findById(id))!,
    );
    expect(composio.delete.mock.calls.flat().sort()).toEqual(['ca_1', 'ca_2']);
    expect(await model.findById(id)).toBeNull();
  });

  it('lists the tools of an app that had none when an account is connected', async () => {
    const { id } = await create();
    composio.tools.mockResolvedValue({ items: [{ inputParameters: {}, slug: 'GMAIL_SEND' }] });
    await connect(id, 'ca_2');
    const toolsOf = async () =>
      (await caller.list()).find((c) => c.id === id)?.tools.map((tool) => tool.toolName);
    expect(await toolsOf()).toEqual(['GMAIL_SEND']);

    // It has them now: another account changes nothing
    await connect(id, 'ca_3');
    expect(composio.tools).toHaveBeenCalledOnce();
  });
});
