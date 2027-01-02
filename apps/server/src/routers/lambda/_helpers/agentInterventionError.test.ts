import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { describe, expect, it } from 'vitest';

import { AGENT_INTERVENTION_AMBIGUOUS_CALLBACK } from '@/database/models/agentIntervention';
import { InterventionContinuationTopicConflictError } from '@/server/services/aiAgent/intervention/errors';

import {
  mapAgentInterventionStateTRPCError,
  mapAgentInterventionTRPCError,
} from './agentInterventionError';

describe('mapAgentInterventionTRPCError', () => {
  it('maps a rejected response to a client error', () => {
    const cause = new Error('AGENT_INTERVENTION_INVALID_ACTION');
    const mapped = mapAgentInterventionTRPCError(cause);

    expect(mapped).toBeInstanceOf(TRPCError);
    expect(mapped).toMatchObject({ cause, code: 'BAD_REQUEST' });
  });

  it('maps a lost race to a conflict', () => {
    expect(
      mapAgentInterventionTRPCError(new Error('AGENT_INTERVENTION_RESOLUTION_CONFLICT')),
    ).toMatchObject({ code: 'CONFLICT' });
    expect(
      mapAgentInterventionTRPCError(new Error('AGENT_INTERVENTION_REVIEW_STALE')),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('maps a tool call found in more than one batch to a conflict', () => {
    expect(
      mapAgentInterventionTRPCError(new Error(AGENT_INTERVENTION_AMBIGUOUS_CALLBACK)),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('maps an unavailable review to a forbidden error', () => {
    expect(
      mapAgentInterventionTRPCError(new Error('AGENT_INTERVENTION_REVIEW_UNAVAILABLE')),
    ).toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    [Code.PermissionDenied, 'FORBIDDEN'],
    [Code.NotFound, 'NOT_FOUND'],
    [Code.InvalidArgument, 'BAD_REQUEST'],
    [Code.FailedPrecondition, 'CONFLICT'],
    [Code.Aborted, 'CONFLICT'],
  ])('maps a refusal of the go-v1 engine to a client error (%s)', (code, expected) => {
    const mapped = mapAgentInterventionTRPCError(new ConnectError('PRIVATE_REASON', code));

    expect(mapped).toMatchObject({ code: expected });
    expect((mapped as TRPCError).message).not.toContain('PRIVATE_REASON');
  });

  it('keeps an unavailable engine a fault', () => {
    const error = new ConnectError('worker', Code.Unavailable);

    expect(mapAgentInterventionTRPCError(error)).toBe(error);
  });

  it('keeps an existing tRPC error untouched', () => {
    const error = new TRPCError({ code: 'NOT_FOUND' });

    expect(mapAgentInterventionTRPCError(error)).toBe(error);
  });

  it('leaves an unrecognized failure alone so genuine faults stay 500', () => {
    const error = new Error('Connection terminated unexpectedly');

    expect(mapAgentInterventionTRPCError(error)).toBe(error);
  });
});

describe('mapAgentInterventionStateTRPCError', () => {
  it('maps a topic held by another run to a conflict', () => {
    const cause = new InterventionContinuationTopicConflictError(
      'Intervention continuation topic repair found a foreign reservation',
    );

    expect(mapAgentInterventionStateTRPCError(cause)).toMatchObject({ cause, code: 'CONFLICT' });
  });

  it('leaves an unrecognized failure alone so genuine faults stay 500', () => {
    const error = new Error('stopPendingApproval: batch has a partial resolution claim');

    expect(mapAgentInterventionStateTRPCError(error)).toBe(error);
  });
});
