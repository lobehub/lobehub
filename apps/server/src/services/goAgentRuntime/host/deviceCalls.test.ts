// @vitest-environment node
import { eq } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AgentFind from '@/database/models/agent/find';
import {
  agentOperations,
  agents,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { localSystemRuntime } from '@/server/services/toolExecution/serverRuntimes/localSystem';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import {
  clean,
  execute,
  executeResult,
  fullState,
  ids,
  parse,
  request,
  scope,
  seed,
  services,
} from './host.testHelper';
import { toolRunFacts } from './runtime';
import { ToolHost } from './toolHost';

const mocks = vi.hoisted(() => ({
  accessUnreadable: false,
  device: vi.fn(),
  read: vi.fn(),
  sign: vi.fn(),
  upload: vi.fn(),
}));
vi.mock('@/libs/trpc/utils/internalJwt', async (original) => ({
  ...(await original<object>()),
  signHeteroOperationJWT: mocks.sign,
}));
vi.mock('@/database/models/agent/find', async (original) => {
  const find = await original<typeof AgentFind>();
  return {
    ...find,
    getRunAgentAccess: async (...args: Parameters<typeof find.getRunAgentAccess>) => {
      if (mocks.accessUnreadable) throw new Error('the database is gone');
      return find.getRunAgentAccess(...args);
    },
  };
});
vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_db: unknown, device: unknown, call: unknown) =>
    mocks.device(call, device),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { readExternalAssetForPublish: mocks.read },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    uploadFromBuffer = mocks.upload;
  },
}));

const db = await getTestDB();
const exp = Math.floor(Date.now() / 1000) + 3600;
const token = await new SignJWT({})
  .setExpirationTime(exp)
  .setProtectedHeader({ alg: 'HS256' })
  .sign(new Uint8Array(32));

beforeEach(async () => {
  await seed(db);
  mocks.sign.mockResolvedValue(token);
  mocks.read.mockResolvedValue({ base64: 'QUJD', contentType: 'image/png', success: true });
  mocks.upload.mockResolvedValue({ fileId: 'file', url: 'https://files.example/a.png' });
});
afterEach(() => vi.clearAllMocks());
afterAll(() => clean(db));

const internal = (
  apiName: string,
  args: object,
  visitor?: { shareId: string; userId: string },
  grants: object = {},
) => {
  const shareVisitor = visitor && {
    ...grants,
    agentId: ids.agent,
    shareId: visitor.shareId,
    visitorUserId: visitor.userId,
  };
  return request(toolRunFacts({ principal: { actor: { shareVisitor } } } as never), {
    apiName,
    argumentsJson: JSON.stringify(args),
    dispatchId: `dispatch/${apiName}`,
    internal: true,
    scope: { ...scope, visitor },
  });
};

/** Runs a device tool as the previous engine does. */
const previously = (apiName: string, args: object, context: object = {}) =>
  (
    localSystemRuntime.factory({
      activeDeviceId: 'laptop',
      activeDeviceScope: 'personal',
      agentId: ids.agent,
      operationId: ids.turn,
      serverDB: db,
      toolManifestMap: {},
      userId: ids.user,
      ...context,
    } as never) as Record<string, (args: object) => Promise<any>>
  )[apiName](args);

it('signs a command on a device in as the previous engine does', async () => {
  mocks.device.mockResolvedValue({ content: '', success: true });
  await previously('runCommand', { command: 'lh whoami' });
  const { env } = JSON.parse(mocks.device.mock.calls[0][0].arguments);

  const deps = services(db);
  const keep = [vi.spyOn(deps.stores.main, 'set'), vi.spyOn(deps.stores.main, 'setNew')];
  const logged = (['log', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  const host = new ToolHost(deps);
  const message = await internal('sign_device_run', { deviceId: 'laptop' });
  const { content, success } = await executeResult(host, message);
  expect(success).toBe(true);
  expect(parse(content)).toEqual({
    expiresAtMs: exp * 1000,
    server: env.LOBEHUB_SERVER,
    token: env.LOBEHUB_JWT,
  });
  expect(env.LOBEHUB_JWT).toBe(token);

  // A repeated call gets a fresh one, because none is kept.
  await executeResult(host, message);
  expect(mocks.sign.mock.calls).toEqual(Array.from({ length: 3 }, () => mocks.sign.mock.calls[0]));
  for (const write of keep) expect(write).not.toHaveBeenCalled();
  expect(JSON.stringify(logged.map(({ mock }) => mock.calls))).not.toContain(token);
});

it('asks the device to report the end of a command, as the previous engine does', async () => {
  const running = { commandId: 'shell-1', completionWatch: true, running: true, success: true };
  mocks.device.mockResolvedValue({ content: '', state: running, success: true });
  const args = { command: 'make' };
  await previously('runCommand', args, { activeDeviceId: 'device-1', toolCallId: ids.toolCall });
  const command = {
    apiName: 'runCommand',
    argumentsJson: JSON.stringify(args),
    identifier: 'lobe-local-system',
  };
  const host = new ToolHost(services(db));
  const reply = await execute(host, await request(toolRunFacts(fullState()), command));
  const [previous, current] = mocks.device.mock.calls.map(([, device]) => device);
  expect(previous.completion).toEqual({
    callbackUrl: expect.stringMatching(/^http.*\/api\/agent\/device-tool-completion$/),
    toolCallId: ids.toolCall,
    ttlMs: 40 * 60_000,
  });
  expect(current).toEqual(previous);
  if (reply.case !== 'deferred') throw new Error(`Got ${reply.case}`);
  expect(parse(reply.value.requestJson).state).toMatchObject({
    asyncShell: { commandId: 'shell-1', operationId: ids.turn },
    status: 'pending',
  });

  // A device that does not promise a report is asked for the output instead.
  mocks.device.mockResolvedValue({
    content: 'shell-1',
    state: { ...running, completionWatch: undefined },
    success: true,
  });
  const polled = await request(toolRunFacts(fullState()), { ...command, dispatchId: 'second' });
  expect((await execute(host, polled)).case).toBe('result');
});

it('gives a visitor no sign-in, like the previous engine', async () => {
  mocks.device.mockResolvedValue({ content: '', success: true });
  const visitor = { shareId: 'share', userId: 'visitor' };
  await previously(
    'runCommand',
    { command: 'lh whoami' },
    { agentShareVisitor: { shareId: 'share', visitorUserId: 'visitor' } },
  );
  expect(JSON.parse(mocks.device.mock.calls[0][0].arguments).env).not.toHaveProperty('LOBEHUB_JWT');

  const message = await internal('sign_device_run', { deviceId: 'laptop' }, visitor);
  const { content } = await executeResult(new ToolHost(services(db)), message);
  expect(parse(content)).toEqual({ server: expect.any(String) });
  expect(mocks.sign).not.toHaveBeenCalled();
});

describe('in a workspace', () => {
  const workspaceId = 'host-workspace';
  const colleague = 'host-colleague';
  const removeWorkspace = async () => {
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await db.delete(users).where(eq(users.id, colleague));
  };

  beforeEach(async () => {
    await removeWorkspace();
    await db.insert(users).values({ id: colleague });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'w', primaryOwnerId: ids.user, slug: workspaceId });
    await db.insert(workspaceMembers).values({ role: 'owner', userId: ids.user, workspaceId });
    await db.update(agentOperations).set({ workspaceId }).where(eq(agentOperations.id, ids.turn));
  });
  afterEach(async () => {
    mocks.accessUnreadable = false;
    await removeWorkspace();
  });

  /** The same command by the tool transport of the previous engine, and the answer for Go. */
  const tokens = async (visibility: 'private' | 'public', senderId?: string) => {
    await db.update(agents).set({ visibility, workspaceId }).where(eq(agents.id, ids.agent));
    await db.update(topics).set({ senderId, workspaceId }).where(eq(topics.id, ids.topic));
    mocks.device.mockResolvedValue({ content: '', success: true });
    const host = new ToolHost(services(db));
    const inWorkspace = { scope: { ...scope, workspaceId } };
    const facts = toolRunFacts(fullState());
    await executeResult(
      host,
      await request(facts, {
        ...inWorkspace,
        apiName: 'runCommand',
        argumentsJson: JSON.stringify({ command: 'lh whoami' }),
        identifier: 'lobe-local-system',
      }),
    );
    const answer = await executeResult(
      host,
      await request(facts, {
        ...inWorkspace,
        apiName: 'sign_device_run',
        argumentsJson: JSON.stringify({ deviceId: 'device-1' }),
        dispatchId: 'dispatch/sign_device_run',
        internal: true,
      }),
    );
    return {
      current: parse(answer.content).token,
      previous: JSON.parse(mocks.device.mock.calls[0][0].arguments).env.LOBEHUB_JWT,
    };
  };

  it.each([
    ['a private agent, asked by a colleague', 'private', colleague, undefined],
    ['a private agent, asked by its owner', 'private', undefined, token],
    ['a private agent, asked by its owner in a Channel', 'private', ids.user, token],
    ['a public agent, asked by a colleague', 'public', colleague, token],
  ] as const)(
    'signs a command in as the previous engine does: %s',
    async (_, visibility, senderId, expected) => {
      expect(await tokens(visibility, senderId)).toEqual({ current: expected, previous: expected });
    },
  );

  it('goes on like the previous engine when it cannot read who asked', async () => {
    mocks.accessUnreadable = true;
    expect(await tokens('private', colleague)).toEqual({ current: token, previous: token });
  });
});

const unseen = '[Image: a.png] (upload unavailable — no sign-in; the model cannot view this image)';
const answer = {
  content: unseen,
  state: { agentFiles: ['AGENTS.md'], content: unseen, totalLines: 1 },
  success: true,
};

it('uploads an image a device could only name, as the previous engine does', async () => {
  mocks.device.mockResolvedValue(answer);
  const { content, state } = await previously(
    'readFile',
    { path: 'a.png' },
    { workingDirectory: '/work' },
  );

  const host = new ToolHost(services(db));
  const message = await internal('upload_device_image', {
    cwd: '/work',
    deviceId: 'laptop',
    path: 'a.png',
    result: answer,
  });
  const reply = await executeResult(host, message);
  expect(reply).toMatchObject({ content, success: true });
  expect(parse(reply.stateJson)).toEqual(state);
  expect(state).toMatchObject({ agentFiles: ['AGENTS.md'], images: [{ fileId: 'file' }] });
  expect(mocks.read.mock.calls[1]).toEqual(mocks.read.mock.calls[0]);

  await executeResult(host, message);
  expect(mocks.upload).toHaveBeenCalledTimes(2);
});

it.each([
  ['behind the fence', { visitorFence: { deviceId: 'laptop', sharedPaths: ['/data'] } }, 1],
  ['on another device', { visitorFence: { deviceId: 'cloud', sharedPaths: [] } }, 0],
  // No such device is known, so it is not one the owner opened.
  ['without a fence', { canUseDevice: true }, 0],
])('reads an image for a visitor as the previous engine does: %s', async (_, grants, reads) => {
  mocks.device.mockResolvedValue(answer);
  const visitor = { agentId: ids.agent, shareId: 'share', visitorUserId: 'visitor', ...grants };
  const uploadedBefore = await previously(
    'readFile',
    { path: 'a.png' },
    { agentShareVisitor: visitor, workingDirectory: '/work' },
  );
  const message = await internal(
    'upload_device_image',
    { cwd: '/work', deviceId: 'laptop', path: 'a.png', result: answer },
    { shareId: 'share', userId: 'visitor' },
    grants,
  );
  const reply = await executeResult(new ToolHost(services(db)), message);
  expect(mocks.read).toHaveBeenCalledTimes(2 * reads);
  if (!reads) return expect(reply.content).toBe(unseen);
  expect(reply.content).toBe(uploadedBefore.content);
  expect(mocks.read.mock.calls[1]).toEqual(mocks.read.mock.calls[0]);
  expect(mocks.read.mock.calls[1][0].fence).toEqual({
    agentId: ids.agent,
    sharedPaths: ['/data'],
    visitorUserId: 'visitor',
  });
});

it('leaves what the device said when the image cannot be read', async () => {
  mocks.read.mockResolvedValue({ error: 'offline', success: false });
  const message = await internal('upload_device_image', {
    deviceId: 'laptop',
    path: '/work/a.png',
    result: answer,
  });
  const reply = await executeResult(new ToolHost(services(db)), message);
  expect(reply).toMatchObject({ content: unseen, success: true });
  expect(parse(reply.stateJson)).toEqual(answer.state);
});
