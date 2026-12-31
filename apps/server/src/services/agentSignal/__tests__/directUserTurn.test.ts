import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { isDirectUserTurn } from '../directUserTurn';

describe('isDirectUserTurn', () => {
  it.each([RequestTrigger.Chat, RequestTrigger.Cli])(
    'accepts a person typing via %s',
    (trigger) => {
      expect(isDirectUserTurn({ appContext: {}, trigger })).toBe(true);
    },
  );

  it('accepts a message to a group supervisor', () => {
    expect(
      isDirectUserTurn({
        appContext: { orchestrationRole: 'supervisor' },
        trigger: RequestTrigger.Chat,
      }),
    ).toBe(true);
  });

  it.each([
    'channel',
    RequestTrigger.AgentShare,
    RequestTrigger.Api,
    RequestTrigger.Cron,
    RequestTrigger.Inbox,
    RequestTrigger.Notify,
    RequestTrigger.Scheduled,
    RequestTrigger.Scm,
    RequestTrigger.Task,
    RequestTrigger.TaskCallback,
    RequestTrigger.Verify,
    RequestTrigger.Webhook,
    'some_future_trigger',
    undefined,
  ])('rejects trigger %s', (trigger) => {
    expect(isDirectUserTurn({ trigger })).toBe(false);
  });

  // These inherit the parent's `chat` trigger, so the trigger alone cannot tell them apart.
  it.each([
    { isSubAgent: true },
    { isolationThread: true, isSubAgent: false },
    { orchestrationRole: 'member' as const },
  ])('rejects a delegated run %o under a chat trigger', (appContext) => {
    expect(isDirectUserTurn({ appContext, trigger: RequestTrigger.Chat })).toBe(false);
  });

  it('rejects a message another agent sent', () => {
    expect(isDirectUserTurn({ agentSender: { id: 'agt-1' }, trigger: RequestTrigger.Cli })).toBe(
      false,
    );
  });

  it('accepts only the verified owner of a bot', () => {
    const trigger = RequestTrigger.Bot;

    expect(isDirectUserTurn({ botContext: { isOwner: true }, trigger })).toBe(true);
    expect(isDirectUserTurn({ botContext: { isOwner: false }, trigger })).toBe(false);
    expect(isDirectUserTurn({ trigger })).toBe(false);
  });
});
