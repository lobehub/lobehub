import { describe, expect, it } from 'vitest';

import {
  nextComposerWakeIntent,
  resolveConversationTargetDeviceId,
} from './useConversationManagedDevice';

describe('resolveConversationTargetDeviceId', () => {
  it('resolves pinned device or local targets and ignores chat mode, sandbox, none, and auto', () => {
    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { boundDeviceId: 'cloud-agent', executionTarget: 'device' },
      }),
    ).toBe('cloud-agent');

    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { executionTarget: 'local' },
        currentDeviceId: 'desktop-local',
      }),
    ).toBe('desktop-local');

    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { boundDeviceId: 'cloud-agent', executionTarget: 'device' },
        isChatMode: true,
      }),
    ).toBeUndefined();

    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { boundDeviceId: 'cloud-agent', executionTarget: 'auto' },
      }),
    ).toBeUndefined();

    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { boundDeviceId: 'cloud-agent', executionTarget: 'sandbox' },
      }),
    ).toBeUndefined();

    expect(
      resolveConversationTargetDeviceId({
        agencyConfig: { boundDeviceId: 'cloud-agent', executionTarget: 'none' },
      }),
    ).toBeUndefined();
  });
});

describe('nextComposerWakeIntent', () => {
  it('ignores an existing draft hydrated on topic load and triggers once the user types', () => {
    const initial = nextComposerWakeIntent(undefined, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday',
    });
    expect(initial.triggered).toBe(false);

    // Re-rendering with the same hydrated text does not wake the machine.
    const unchanged = nextComposerWakeIntent(initial, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday',
    });
    expect(unchanged.triggered).toBe(false);

    // Typing additional text triggers pre-warm immediately.
    const typed = nextComposerWakeIntent(unchanged, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday!',
    });
    expect(typed.triggered).toBe(true);
  });

  it('resets when switching topics and triggers on first character or attachment', () => {
    const topicA = nextComposerWakeIntent(undefined, {
      contextKey: 'agt_1_tpc_a',
      hasAttachments: false,
      inputMessage: '',
    });
    const triggeredA = nextComposerWakeIntent(topicA, {
      contextKey: 'agt_1_tpc_a',
      hasAttachments: false,
      inputMessage: 'h',
    });
    expect(triggeredA.triggered).toBe(true);

    const topicB = nextComposerWakeIntent(triggeredA, {
      contextKey: 'agt_1_tpc_b',
      hasAttachments: false,
      inputMessage: '',
    });
    expect(topicB.triggered).toBe(false);

    const withAttachment = nextComposerWakeIntent(topicB, {
      contextKey: 'agt_1_tpc_b',
      hasAttachments: true,
      inputMessage: '',
    });
    expect(withAttachment.triggered).toBe(true);
  });
});
