// @vitest-environment node
/**
 * A command that outlives its call on a device, with the real Go engine and the
 * entry point that takes its end from the gateway.
 *
 * Runs like start/parity.integration.test.ts.
 */
import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  aiProviders,
  devices,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { deviceToolCompletion } from '@/server/router-hono/agent/handlers/deviceToolCompletion';
import { AiAgentService } from '@/server/services/aiAgent';

import { openVendor } from '../start/vendor.testHelper';
import { openWorker } from '../start/worker.testHelper';

const { database, vendorPort } = await vi.hoisted(async () => {
  const { createServer } = await import('node:net');
  const vendorPort = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
  Object.assign(process.env, {
    DEVICE_GATEWAY_SERVICE_TOKEN: 'device-command',
    DEVICE_GATEWAY_URL: `http://127.0.0.1:${vendorPort}`,
    KEY_VAULTS_SECRET: 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=',
    REDIS_PREFIX: `device-command-${process.pid}`,
    REDIS_URL: process.env.AGENT_RUNTIME_INTEROP_REDIS_URL,
    S3_ACCESS_KEY_ID: 'device-command',
    S3_BUCKET: 'device-command',
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_SECRET_ACCESS_KEY: 'device-command',
    // The stand-in for the vendors listens on this machine.
    SSRF_ALLOW_PRIVATE_IP_ADDRESS: '1',
  });
  return { database: { current: undefined as unknown }, vendorPort };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;
const userId = 'user_device_command';
const agentId = 'agt_device_command';
const topicId = 'tpc_device_command';
const deviceId = 'laptop_device_command';
const wait = { interval: 50, timeout: 30_000 };

let db: LobeChatDatabase;
let vendor: Awaited<ReturnType<typeof openVendor>>;
let worker: Awaited<ReturnType<typeof openWorker>>;

describe.skipIf(!redisUrl)('a command that outlives its call', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    db = await getTestDB();
    database.current = db;
    vendor = await openVendor(vendorPort);
    vendor.devices.push(deviceId);
    worker = await openWorker({
      databaseUrl: await getTestDatabaseUrl(),
      db,
      deviceUrl: vendor.url,
      redisUrl: redisUrl!,
    });
  }, 300_000);

  afterAll(async () => {
    worker?.close();
    vendor?.close();
    await db?.delete(users).where(eq(users.id, userId));
  });

  beforeEach(async () => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: 'openai',
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-test', baseURL: `${vendor.url}/v1` }),
      ),
      settings: {},
      source: 'builtin',
      userId,
    });
    await db.insert(devices).values({
      defaultCwd: '/work',
      deviceId,
      hostname: 'laptop',
      identitySource: 'machine-id',
      platform: 'darwin',
      userId,
    });
    await db.insert(agents).values({
      agencyConfig: { boundDeviceId: deviceId, executionTarget: 'device' },
      chatConfig: { enableAgentMode: true },
      id: agentId,
      model: 'gpt-4o',
      plugins: [],
      provider: 'openai',
      title: 'Builder',
      userId,
    });
    await db.insert(topics).values({
      agentId,
      id: topicId,
      metadata: { harness: 'go-v1' },
      title: 'T',
      userId,
    });
  });

  const becomes = (turnId: string, status: string) =>
    vi.waitFor(async () => {
      const [turn] = await db
        .select({ status: agentOperations.status })
        .from(agentOperations)
        .where(eq(agentOperations.id, turnId));
      expect(turn.status, worker.log.slice(-5).join('')).toBe(status);
    }, wait);

  // The gateway here never says that the command ended, so that looking for the end
  // does not help the turn. Only the report of the device does.
  it.each(['the same', 'another'])('goes on with %s worker once the device reports', async (by) => {
    let call: Record<string, string> = {};
    vendor.answerCalls(({ actionId, dispatchId, operationId, toolCallId }) => {
      call = { actionId, dispatchId, operationId, toolCallId };
      const state = { commandId: 'shell', completionWatch: true, running: true, success: true };
      return { result: { content: 'Running', state, success: true }, status: 'pending' };
    });
    const tool = (id: string, name: string, args: object) => ({ calls: [{ args, id, name }] });
    vendor.plan([
      tool('call_0', 'lobe-activator____activateTools', { identifiers: ['lobe-local-system'] }),
      tool('call_1', 'lobe-local-system____runCommand', { command: 'make' }),
      { text: 'It is built.' },
    ]);
    const { operationId: turnId } = await new AiAgentService(db, userId).execAgent({
      agentId,
      appContext: { topicId },
      clientCapabilities: ['go-v1'],
      interactiveStart: true,
      prompt: 'Build it.',
      trigger: 'chat',
      userInterventionConfig: { approvalMode: 'headless' },
    });
    await becomes(turnId, 'waiting_for_async_tool');
    if (by === 'another') await worker.replaceEngine();

    /** What the gateway posts, and how it is answered. */
    const report = async () => {
      const state = { exitCode: 0, output: 'built', running: false };
      const result = { content: 'built', state, success: true };
      const { status } = await deviceToolCompletion({
        json: (value: unknown, status = 200) => Response.json(value, { status }),
        req: { json: async () => ({ ...call, deviceId, engine: 'go-v1', result, userId }) },
      } as never);
      return status;
    };
    // The device may not hear the first answer.
    expect([await report(), await report()]).toEqual([200, 200]);
    await becomes(turnId, 'done');
    expect(await report()).toBe(200);

    expect(vendor.requests).toHaveLength(3);
    expect(JSON.parse(vendor.requests[2].body).messages.at(-1)).toMatchObject({
      content: 'built',
      tool_call_id: 'call_1',
    });
    const cards = await db
      .select({ content: messages.content })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), eq(messages.role, 'tool')))
      .orderBy(asc(messages.createdAt));
    expect(cards).toHaveLength(2);
    expect(cards[1].content).toBe('built');
  });
});
