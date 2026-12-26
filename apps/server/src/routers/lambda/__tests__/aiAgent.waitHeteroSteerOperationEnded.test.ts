// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SILENT_TRPC_ERROR_LOG_KEY } from '@/libs/trpc/utils/errorLogger';
import type * as OperationPrincipalModule from '@/server/services/heterogeneousAgent/operationPrincipal';
import { HeteroOperationPrincipalError } from '@/server/services/heterogeneousAgent/operationPrincipal';

import { aiAgentRouter } from '../aiAgent';

const { resolvePrincipal } = vi.hoisted(() => ({ resolvePrincipal: vi.fn() }));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/server/services/heterogeneousAgent/operationPrincipal', async (importOriginal) => ({
  ...(await importOriginal<typeof OperationPrincipalModule>()),
  resolveActiveHeteroOperationPrincipal: resolvePrincipal,
}));

const operationClaims = {
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['hetero:ingest', 'hetero:finish', 'hetero:intervention:read'],
  exp: 1_789_327_443,
  iat: 1_789_313_043,
  iss: 'urn:lobehub:internal',
  jti: 'jti-1',
  operation_id: 'op-1',
  purpose: 'hetero-operation',
  sub: 'user-1',
  workspace_id: 'workspace-1',
};

const caller = () =>
  aiAgentRouter.createCaller({
    jwtPayload: { userId: operationClaims.sub },
    oidcAuth: operationClaims,
    userId: operationClaims.sub,
  } as any);

const waitError = async () => {
  try {
    await caller().waitHeteroSteer({ operationId: 'op-1' });
  } catch (error) {
    return error as { cause?: Record<string, unknown>; code?: string };
  }
  throw new Error('waitHeteroSteer resolved');
};

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * Regression: a local session that outlived its server-side run kept polling
 * `waitHeteroSteer`, and every expected 409 was logged with a full stack.
 */
describe('aiAgentRouter.waitHeteroSteer on an ended operation', () => {
  it('answers CONFLICT without writing the error log', async () => {
    resolvePrincipal.mockRejectedValue(
      new HeteroOperationPrincipalError('Operation has already ended', 409),
    );

    const error = await waitError();

    expect(error.code).toBe('CONFLICT');
    expect(error.cause?.[SILENT_TRPC_ERROR_LOG_KEY]).toBe(true);
  });

  it('still logs a token scope refusal', async () => {
    resolvePrincipal.mockRejectedValue(
      new HeteroOperationPrincipalError('Operation is outside the token scope', 403),
    );

    const error = await waitError();

    expect(error.code).toBe('FORBIDDEN');
    expect(error.cause?.[SILENT_TRPC_ERROR_LOG_KEY]).toBeUndefined();
  });
});
