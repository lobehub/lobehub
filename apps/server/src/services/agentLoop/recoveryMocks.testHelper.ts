// Install the mocks before a test module can import a real runtime or billing client.
import './runtime.testHelper';

import { vi } from 'vitest';

import { deployment } from './recovery.testHelper';
import { acquireRequest, workerProfile } from './turnFixture';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: async () => workerProfile(acquireRequest('probe').capabilities),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: vi.fn(),
  afterUnscoped: vi.fn(),
}));
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  requireLoopDeployment: () => deployment,
}));
