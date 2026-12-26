// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { type OperationCreationParams } from '../types';
import { createOperation, type CreateOperationDeps } from './createOperation';

const startWith = async (
  appContext: OperationCreationParams['appContext'],
  agentShareVisitor?: OperationCreationParams['agentShareVisitor'],
) => {
  const recordStart = vi.fn().mockResolvedValue(true);
  const deps = {
    agentOperationModel: { recordDispatchFailure: vi.fn() },
    baseURL: 'http://localhost/api/agent',
    completionLifecycle: { recordStart },
    coordinator: { createAgentOperation: vi.fn(), saveAgentState: vi.fn() },
    queueService: { scheduleMessage: vi.fn().mockResolvedValue('queued') },
    resolveLlmExecutor: vi.fn(),
  } as unknown as CreateOperationDeps;
  await createOperation(deps, {
    agentConfig: {},
    agentShareVisitor,
    appContext,
    initialContext: { phase: 'user_input' },
    modelRuntimeConfig: { model: 'test' },
    operationId: 'provenance-op',
    toolSet: { manifestMap: {} },
    userId: 'test-user',
  } as OperationCreationParams);
  return recordStart.mock.calls[0][0];
};

describe('operation provenance on the durable row', () => {
  it('keeps only the visitor run owner for cleanup after snapshot loss', async () => {
    const visitor = { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' };
    const row = await startWith(
      {},
      { ...visitor, visitorScope: { provider: 'p', workspaceId: null } },
    );
    expect(row.metadata.visitorRunOwner).toStrictEqual({ userId: 'visitor', workspaceId: null });
    expect(row.metadata).not.toHaveProperty('agentShareVisitor');
    const creatorFunded = await startWith({}, visitor);
    expect(creatorFunded.metadata).not.toHaveProperty('visitorRunOwner');
  });

  it('keeps the API key that started the run', async () => {
    const row = await startWith({ apiKeyId: 'key_1' });
    expect(row.metadata).toMatchObject({ apiKeyId: 'key_1' });
  });

  it('records no API key for a run no key started', async () => {
    const row = await startWith({});
    expect(row.metadata).not.toHaveProperty('apiKeyId');
  });

  it('keeps the OAuth client whose token started the run', async () => {
    const row = await startWith({ oauthClientId: 'lca_cli' });
    expect(row.metadata).toMatchObject({ clientId: 'lca_cli' });
  });

  it('records no OAuth client for a run no client started', async () => {
    const row = await startWith({ apiKeyId: 'key_1' });
    expect(row.metadata).not.toHaveProperty('clientId');
  });
});
