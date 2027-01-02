import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bootstrapServer } from './bootstrap';

const mocks = vi.hoisted(() => ({
  ensureRunning: vi.fn(async () => {}),
  fileLogger: vi.fn(),
  installFetchDataCache: vi.fn(),
  register: vi.fn(),
  createGoalNoticeSender: vi.fn((_deps: { getDB: () => Promise<unknown> }) => 'goal-notices'),
  createTaskNoticeSender: vi.fn((_deps: { getDB: () => Promise<unknown> }) => 'task-notices'),
  registerDocumentBodySweeper: vi.fn(),
  registerGoalChangeListener: vi.fn(),
  registerTaskChangeListener: vi.fn(),
  resume: vi.fn(async () => {}),
  sweep: vi.fn(async () => {}),
}));

vi.mock('@/libs/debug-file-logger', () => {
  mocks.fileLogger();
  return {};
});
vi.mock('@/server/services/gateway', () => ({
  GatewayService: class {
    ensureRunning = mocks.ensureRunning;
  },
}));
vi.mock('@lobechat/database', () => ({ getServerDB: async () => 'db' }));
vi.mock('@/business/server/agent-transfer/jobRunner', () => ({
  resumePendingAgentTransferJobs: mocks.resume,
}));
vi.mock('@/database/utils/documentBody', () => ({
  registerDocumentBodySweeper: mocks.registerDocumentBodySweeper,
}));
vi.mock('@/database/utils/goalChanges', () => ({
  registerGoalChangeListener: mocks.registerGoalChangeListener,
}));
vi.mock('@/database/utils/taskChanges', () => ({
  registerTaskChangeListener: mocks.registerTaskChangeListener,
}));
vi.mock('@/server/services/realtime/goalNotices', () => ({
  createGoalNoticeSender: mocks.createGoalNoticeSender,
}));
vi.mock('@/server/services/realtime/taskNotices', () => ({
  createTaskNoticeSender: mocks.createTaskNoticeSender,
}));
vi.mock('@/server/services/document/bodyStorage', () => ({
  sweepDeletedDocumentBodies: mocks.sweep,
}));
vi.mock('@lobechat/observability-otel/node', () => ({ register: mocks.register }));
vi.mock('../utils/fetchDataCache', () => ({ installFetchDataCache: mocks.installFetchDataCache }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mocks.ensureRunning.mockClear();
  mocks.register.mockClear();
  mocks.resume.mockClear();
});

describe('bootstrapServer', () => {
  it('starts the gateway, resumes jobs and registers telemetry on a self-hosted server', async () => {
    await bootstrapServer({
      DATABASE_URL: 'postgres://db',
      ENABLE_TELEMETRY: '1',
      NODE_ENV: 'production',
    });
    await settle();

    expect(mocks.installFetchDataCache).toHaveBeenCalled();
    expect(mocks.ensureRunning).toHaveBeenCalledOnce();
    expect(mocks.resume).toHaveBeenCalledWith('db');
    expect(mocks.register).toHaveBeenCalledWith({ version: expect.any(String) });
  });

  it('registers the sweeper that deletes the S3 bodies of hard-deleted documents', async () => {
    mocks.registerDocumentBodySweeper.mockClear();

    await bootstrapServer({ DATABASE_URL: 'postgres://db', NODE_ENV: 'production' });
    const [sweeper] = mocks.registerDocumentBodySweeper.mock.calls[0] as [
      (ids: string[]) => Promise<void>,
    ];
    await sweeper(['docs_1']);

    expect(mocks.sweep).toHaveBeenCalledWith('db', ['docs_1']);
  });

  it('registers no sweeper without a database', async () => {
    mocks.registerDocumentBodySweeper.mockClear();
    mocks.registerGoalChangeListener.mockClear();
    mocks.registerTaskChangeListener.mockClear();

    await bootstrapServer({ NODE_ENV: 'production' });

    expect(mocks.registerDocumentBodySweeper).not.toHaveBeenCalled();
    expect(mocks.registerGoalChangeListener).not.toHaveBeenCalled();
    expect(mocks.registerTaskChangeListener).not.toHaveBeenCalled();
  });

  it('announces goal changes written in the database package to the clients that show them', async () => {
    mocks.registerGoalChangeListener.mockClear();

    await bootstrapServer({ DATABASE_URL: 'postgres://db', NODE_ENV: 'production' });

    expect(mocks.registerGoalChangeListener).toHaveBeenCalledWith('goal-notices');
    const [deps] = mocks.createGoalNoticeSender.mock.calls.at(-1)!;
    await expect(deps.getDB()).resolves.toBe('db');
  });

  it('announces task status changes written in the database package to the clients that show them', async () => {
    mocks.registerTaskChangeListener.mockClear();

    await bootstrapServer({ DATABASE_URL: 'postgres://db', NODE_ENV: 'production' });

    expect(mocks.registerTaskChangeListener).toHaveBeenCalledWith('task-notices');
    const [deps] = mocks.createTaskNoticeSender.mock.calls.at(-1)!;
    await expect(deps.getDB()).resolves.toBe('db');
  });

  it('lets the hosted build register telemetry in place of the default', async () => {
    const registerTelemetry = vi.fn(async () => {});

    await bootstrapServer({ ENABLE_TELEMETRY: '1', NODE_ENV: 'production' }, { registerTelemetry });

    expect(registerTelemetry).toHaveBeenCalledOnce();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('leaves the gateway to the cron job on a hosted deployment', async () => {
    await bootstrapServer({
      DATABASE_URL: 'postgres://db',
      DEPLOY_PLATFORM: 'aws',
      NODE_ENV: 'production',
    });
    await settle();

    expect(mocks.ensureRunning).not.toHaveBeenCalled();
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('does nothing that needs a database without one, nor telemetry in development', async () => {
    await bootstrapServer({ ENABLE_TELEMETRY: '1', NODE_ENV: 'development' });
    await settle();

    expect(mocks.fileLogger).toHaveBeenCalled();
    expect(mocks.ensureRunning).not.toHaveBeenCalled();
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('starts bots in development only when asked to', async () => {
    await bootstrapServer({
      DATABASE_URL: 'postgres://db',
      ENABLE_BOT_IN_DEV: '1',
      NODE_ENV: 'development',
    });
    await settle();

    expect(mocks.ensureRunning).toHaveBeenCalledOnce();
  });
});
