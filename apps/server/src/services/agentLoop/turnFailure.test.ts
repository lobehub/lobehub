import { AgentRuntimeErrorType, type ChatMessageError, type LoopContext } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { formatErrorForState } from '@/server/modules/AgentRuntime/formatErrorForState';

import { abandonedError, turnFailure } from './turnFailure';

const agentShare = { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' };
const external = {
  agentType: 'codex',
  assistantId: 'reply',
  binding: 'session',
  committedSeq: 0,
  deviceId: 'device',
  lastStepIndex: 0,
  sessionId: 'session',
  tailId: 'reply',
};
const blocked = { input: 401, limit: 400, repairs: 0, source: 'estimated' } as const;
const context = { blocked } as unknown as LoopContext;
const overflow = {
  attribution: 'user',
  category: 'request',
  countAsFailure: false,
  httpStatus: 400,
  isFallback: false,
  numericId: 4002,
  retryable: false,
  severity: 'info',
  type: 'ExceededContextWindow',
};
const generic = {
  attribution: 'harness',
  category: 'provider',
  countAsFailure: true,
  httpStatus: 470,
  isFallback: true,
  numericId: 8001,
  retryable: false,
  severity: 'error',
  type: 'AgentRuntimeError',
};
const harness = {
  attribution: 'harness',
  category: 'stream',
  countAsFailure: true,
  httpStatus: 500,
  isFallback: false,
  retryable: false,
  severity: 'error',
};
const pipeline = { ...harness, numericId: 7006, type: 'ContextEnginePipelineError' };
const inactive = { ...harness, numericId: 7002, type: 'OperationInactivityTimeout' };

describe('the error of a turn that the engine ended', () => {
  it.each([
    ['invalid_context', pipeline, 'The agent could not prepare the model input.'],
    ['required_material', pipeline, expect.stringContaining('attachment or instruction')],
    ['plan_changed', generic, 'The execution settings changed during a model request.'],
    ['action_rejected', generic, 'The requested tool action is no longer authorized.'],
    ['dependency_failed', generic, 'A required tool action did not complete successfully.'],
    ['invalid_tool', generic, expect.stringContaining('could not be validated')],
    ['budget', generic, 'The agent reached its execution budget.'],
    ['error', generic, 'Model request failed.'],
  ])('classifies %s completely', (reason, spec, message) => {
    expect(turnFailure({}, reason)).toEqual({ ...spec, body: { code: reason }, message });
  });

  // Goals and tasks give a lost run another attempt. They know it by this text.
  it('reports a lost worker as the previous engine reports an abandoned run', () => {
    const message = 'Operation abandoned: interrupted';
    const error = { ...inactive, body: { message, reason: 'interrupted' }, message };
    expect(turnFailure({}, 'interrupted')).toEqual(error);
    expect(turnFailure({ external }, 'interrupted')).toEqual(error);
    expect(abandonedError('interrupted')).toEqual(error);
  });

  it('keeps the explanation of an external agent', () => {
    expect(turnFailure({ external }, 'error')).toEqual({
      ...generic,
      body: { code: 'error' },
      message: 'External agent execution failed.',
    });
  });
});

describe('an input that is too long', () => {
  it.each([
    ['the owner', {}, /1 above the input budget of 400/],
    ['a visitor', { agentShare }, /^The input exceeds the available context\./],
    ['an external caller', { external }, /External agent execution failed/],
  ])('has the same type for %s', (_, state, message) => {
    expect(turnFailure(state, 'context_budget', context)).toEqual({
      ...overflow,
      body: { code: 'context_budget' },
      message: expect.stringMatching(message),
    });
  });

  it.each([{}, { agentShare }, { external }])('keeps the answer of the provider', (state) => {
    const provider = formatErrorForState({
      error: { code: 'context_length_exceeded', message: 'maximum context length is 8000 tokens' },
      errorType: AgentRuntimeErrorType.ExceededContextWindow,
      provider: 'openai',
    });
    expect(provider).toMatchObject(overflow);
    expect(turnFailure(state, 'context_budget', context, provider)).toEqual(provider);
  });

  it('names an overflow that the provider error did not classify', () => {
    const provider: ChatMessageError = formatErrorForState({
      error: { message: 'input rejected' },
      errorType: AgentRuntimeErrorType.ProviderBizError,
      provider: 'custom',
    });
    expect(provider.type).toBe('ProviderBizError');
    expect(turnFailure({}, 'context_budget', context, provider)).toEqual({
      ...overflow,
      body: provider.body,
      message: provider.message,
    });
  });

  it('leaves every other provider error as it was stored', () => {
    const provider = formatErrorForState({
      error: { message: 'no credit' },
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      provider: 'openai',
    });
    expect(turnFailure({}, 'error', undefined, provider)).toEqual(provider);
  });
});
