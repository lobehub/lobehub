import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { expect, it } from 'vitest';

import { ClientRelayUnavailable, rethrowLoopAdmissionError } from './admissionError';
import { PlanChanged } from './sources';

it('distinguishes host exceptions from permission failures and ordinary Connect errors', () => {
  for (const failure of [
    new ConnectError('REVOKED', Code.PermissionDenied),
    new ConnectError('STALE_EPOCH', Code.FailedPrecondition),
    new ClientRelayUnavailable(),
  ]) {
    expect(failure).toBeInstanceOf(ConnectError);
    expect(failure).not.toBeInstanceOf(PlanChanged);
  }
  const changed = new PlanChanged();
  expect(changed).toBeInstanceOf(PlanChanged);
  expect(changed).not.toBeInstanceOf(ClientRelayUnavailable);
});

it.each([
  [Code.PermissionDenied, 'FORBIDDEN'],
  [Code.Unauthenticated, 'UNAUTHORIZED'],
  [Code.InvalidArgument, 'BAD_REQUEST'],
  [Code.NotFound, 'NOT_FOUND'],
  [Code.FailedPrecondition, 'CONFLICT'],
  [Code.AlreadyExists, 'CONFLICT'],
  [Code.Aborted, 'CONFLICT'],
  [Code.ResourceExhausted, 'TOO_MANY_REQUESTS'],
  [Code.Internal, 'SERVICE_UNAVAILABLE'],
] as const)(
  'maps admission code %s to %s without exposing internal evidence',
  async (code, external) => {
    const result = await Promise.reject(new ConnectError('REVOKED private-file-id', code))
      .catch(rethrowLoopAdmissionError)
      .catch((error) => error);
    expect(result).toBeInstanceOf(TRPCError);
    expect(result.code).toBe(external);
    expect(result.message).not.toMatch(/REVOKED|private-file-id|permission_denied/);
    expect(result.cause).toBeUndefined();
  },
);
it('preserves an existing application error', async () => {
  const error = new TRPCError({ code: 'CONFLICT', message: 'Application conflict' });
  await expect(Promise.reject(error).catch(rethrowLoopAdmissionError)).rejects.toBe(error);
});
