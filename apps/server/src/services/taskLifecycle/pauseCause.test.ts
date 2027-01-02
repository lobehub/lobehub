import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { describe, expect, it } from 'vitest';

import { getInsufficientBudgetErrorType, resolveAutomationPauseCause } from './pauseCause';

describe('resolveAutomationPauseCause', () => {
  it.each([
    ChatErrorType.FreePlanLimit,
    ChatErrorType.InsufficientBudgetForAgentRunFee,
    ChatErrorType.InsufficientBudgetForModel,
    ChatErrorType.SubscriptionPlanLimit,
  ])('reads %s as out of usage', (errorCode) => {
    expect(resolveAutomationPauseCause({ errorCode })).toBe('insufficientBudget');
  });

  it('reads the Forbidden refusal classified as quota as a paid-only model', () => {
    expect(resolveAutomationPauseCause({ errorCategory: 'quota', errorCode: '403' })).toBe(
      'paidModelRequired',
    );
  });

  it('reads the dedicated plan refusal as a paid-only model', () => {
    expect(resolveAutomationPauseCause({ errorCode: ChatErrorType.PlanModelNotIncluded })).toBe(
      'paidModelRequired',
    );
  });

  it.each([
    [{ errorCode: '403' }],
    [{ errorCategory: 'auth', errorCode: '403' }],
    [{ errorCategory: 'quota', errorCode: 'InsufficientQuota' }],
    [{ errorCode: 'ProviderNetworkError' }],
    [{ errorCategory: 'quota' }],
    [{}],
  ])('leaves other failures without a cause: %o', (input) => {
    expect(resolveAutomationPauseCause(input)).toBeUndefined();
  });
});

describe('getInsufficientBudgetErrorType', () => {
  it.each([
    ChatErrorType.FreePlanLimit,
    ChatErrorType.InsufficientBudgetForAgentRunFee,
    ChatErrorType.InsufficientBudgetForModel,
    ChatErrorType.SubscriptionPlanLimit,
  ])('reads a TRPCError refusal %s as out of usage', (type) => {
    expect(
      getInsufficientBudgetErrorType(new TRPCError({ code: 'PAYMENT_REQUIRED', message: type })),
    ).toBe(type);
  });

  it('reads a model-runtime error payload by its errorType', () => {
    expect(
      getInsufficientBudgetErrorType({
        error: {},
        errorType: ChatErrorType.InsufficientBudgetForModel,
      }),
    ).toBe(ChatErrorType.InsufficientBudgetForModel);
  });

  it.each([
    [new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found: agt_1' })],
    [new TRPCError({ code: 'PAYMENT_REQUIRED', message: 'Payment required' })],
    [new Error('fetch failed')],
    [new Error(`wrapped: ${ChatErrorType.InsufficientBudgetForAgentRunFee}`)],
    [{ errorType: 'ProviderNetworkError' }],
    ['InsufficientBudgetForModel'],
    [undefined],
    [null],
  ])('leaves other errors alone: %s', (error) => {
    expect(getInsufficientBudgetErrorType(error)).toBeUndefined();
  });
});
