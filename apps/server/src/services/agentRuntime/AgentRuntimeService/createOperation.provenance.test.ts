// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { type OperationCreationParams } from '../types';
import { createOperation, type CreateOperationDeps } from './createOperation';

const startWith = async (appContext: OperationCreationParams['appContext']) => {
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
  it('keeps the API key that started the run', async () => {
    const row = await startWith({ apiKeyId: 'key_1' });
    expect(row.metadata).toMatchObject({ apiKeyId: 'key_1' });
  });

  it('records no API key for a run no key started', async () => {
    const row = await startWith({});
    expect(row.metadata).not.toHaveProperty('apiKeyId');
  });
});
