import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { type DeferInitInput, shouldDeferOperationInit } from '../deferInitGate';

describe('shouldDeferOperationInit', () => {
  const plainSend: DeferInitInput = {
    autoStart: true,
    hasOrchestration: false,
    queueRuntimeEnabled: true,
    request: { runAttachments: {} } as DeferInitInput['request'],
    trigger: RequestTrigger.Chat,
  };

  it('defers a plain chat send', () => {
    expect(shouldDeferOperationInit(plainSend)).toBe(true);
  });

  it.each<[string, Partial<DeferInitInput>]>([
    ['no queue runtime', { queueRuntimeEnabled: false }],
    ['an orchestrated run', { hasOrchestration: true }],
    ['a non-chat trigger', { trigger: 'cron' }],
    ['a run its caller steps', { autoStart: false }],
  ])('keeps the init synchronous for %s', (_, override) => {
    expect(shouldDeferOperationInit({ ...plainSend, ...override })).toBe(false);
  });

  it.each([
    ['a resume', { resume: true }],
    ['an approval', { resumeApproval: {} }],
    ['a batch approval', { resumeApprovals: [{}] }],
    ['a run from history', { resumeFromHistory: true }],
    ['a tool result', { resumeToolResult: {} }],
    ['a fixed device', { isFixedDeviceTarget: true }],
    ['a required device', { requireDevice: true }],
  ])('keeps the init synchronous for %s', (_, request) => {
    expect(
      shouldDeferOperationInit({
        ...plainSend,
        request: { ...plainSend.request, ...request } as DeferInitInput['request'],
      }),
    ).toBe(false);
  });
});
