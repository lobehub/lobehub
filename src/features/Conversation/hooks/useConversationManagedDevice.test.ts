import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearHydratedDraftState,
  recordHydratedDraft,
  saveDraft,
} from '@/features/ChatInput/draftStorage';
import { resetInflightWakes } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { deviceService } from '@/services/device';

import {
  nextComposerWakeIntent,
  resolveConversationTargetDeviceId,
  useWakeManagedDeviceOnTyping,
} from './useConversationManagedDevice';

const cloudDevice = {
  deviceId: 'cloud-1',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  scope: 'personal' as const,
};
let deviceOnline = false;
const refreshDevices = vi.fn(async () => [{ ...cloudDevice, online: deviceOnline }]);

vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => ({
    data: [{ ...cloudDevice, online: deviceOnline }],
    error: undefined,
    isConfirmed: true,
    isLoading: false,
    isValidating: false,
    mutate: refreshDevices,
  }),
}));

vi.mock('@/services/device', () => ({
  deviceService: { touchDeviceActivity: vi.fn(), wakeManagedDevice: vi.fn() },
}));

let currentAgencyConfig: { boundDeviceId?: string; executionTarget?: string } = {
  boundDeviceId: 'cloud-1',
  executionTarget: 'device',
};
const mockTrack = vi.fn();

vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => ({
    agencyConfig: currentAgencyConfig,
    isPreferenceLoading: false,
    workspaceScoped: false,
  }),
}));

vi.mock('@/store/agent', () => ({ useAgentStore: () => false }));
vi.mock('@/store/agent/selectors', () => ({
  chatConfigByIdSelectors: { isChatModeById: () => () => false },
}));
vi.mock('@/store/electron', () => ({ useElectronStore: () => undefined }));
vi.mock('@/store/file', () => ({
  fileChatSelectors: {
    chatContextSelections: () => () => [],
    chatUploadFileList: () => () => [],
  },
  useFileStore: () => 0,
}));
vi.mock('@/store/chat', () => ({ useChatStore: () => false }));
vi.mock('@/store/chat/selectors', () => ({ chatPortalSelectors: {} }));
vi.mock('@/libs/analytics/client', () => ({
  useAnalytics: () => ({ analytics: { track: mockTrack } }),
}));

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
  it('ignores an existing draft hydrated on topic load and counts once the user types', () => {
    const initial = nextComposerWakeIntent(undefined, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday',
    });
    expect(initial.intent).toBe(0);

    // Re-rendering with the same hydrated text does not wake the machine.
    const unchanged = nextComposerWakeIntent(initial, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday',
    });
    expect(unchanged).toBe(initial);

    // Typing additional text is one pre-warm request.
    const typed = nextComposerWakeIntent(unchanged, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday!',
    });
    expect(typed.intent).toBe(1);

    // Every further keystroke is a fresh request; nothing stays latched.
    const typedMore = nextComposerWakeIntent(typed, {
      contextKey: 'agt_1_tpc_1',
      hasAttachments: false,
      inputMessage: 'saved draft from yesterday!!',
    });
    expect(typedMore.intent).toBe(2);
  });

  it('starts a new conversation without intent and counts the first character or attachment', () => {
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
    expect(triggeredA.intent).toBe(1);

    const topicB = nextComposerWakeIntent(triggeredA, {
      contextKey: 'agt_1_tpc_b',
      hasAttachments: false,
      inputMessage: '',
    });
    expect(topicB.intent).toBe(0);

    const withAttachment = nextComposerWakeIntent(topicB, {
      contextKey: 'agt_1_tpc_b',
      hasAttachments: true,
      inputMessage: '',
    });
    expect(withAttachment.intent).toBe(1);

    // Attachments that stay attached are one gesture, not one per render.
    const stillAttached = nextComposerWakeIntent(withAttachment, {
      contextKey: 'agt_1_tpc_b',
      hasAttachments: true,
      inputMessage: '',
    });
    expect(stillAttached).toBe(withAttachment);
  });
});

describe('useWakeManagedDeviceOnTyping', () => {
  const props = { agentId: 'agt_1', contextKey: 'agt_1_tpc_1', topicId: 'tpc_1' };

  beforeEach(() => {
    window.localStorage.clear();
    clearHydratedDraftState();
    currentAgencyConfig = { boundDeviceId: 'cloud-1', executionTarget: 'device' };
    deviceOnline = false;
    resetInflightWakes();
    vi.clearAllMocks();
    vi.mocked(deviceService.wakeManagedDevice).mockResolvedValue({ success: true });
  });

  it('wakes once per typing gesture and never re-wakes a machine that fell asleep while the tab idled', async () => {
    const { rerender, result } = renderHook(
      (inputMessage: string) => useWakeManagedDeviceOnTyping({ ...props, inputMessage }),
      { initialProps: '' },
    );
    expect(result.current.sleeping).toBe(true);
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();

    // The server accepts the wake and the next device-list refresh shows the machine online.
    vi.mocked(deviceService.wakeManagedDevice).mockImplementation((async () => {
      deviceOnline = true;
      return { success: true };
    }) as unknown as typeof deviceService.wakeManagedDevice);
    rerender('h');
    await waitFor(() => expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1));

    // Online: the wake settles and the composer goes back to observing.
    rerender('h');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.sleeping).toBe(false);

    // The machine suspends again while the tab idles: no new wake without a new gesture.
    deviceOnline = false;
    rerender('h');
    await waitFor(() => expect(result.current.sleeping).toBe(true));
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1);

    // The next keystroke is a fresh gesture and wakes it again.
    rerender('hi');
    await waitFor(() => expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(2));
    expect(mockTrack).toHaveBeenLastCalledWith({
      name: 'managed_device_prewarm_on_typing',
      properties: { spm: 'chat.composer.prewarm' },
    });
  });

  it('does not leak typing intent from an unbound conversation when switching into a sleeping cloud-device conversation', async () => {
    currentAgencyConfig = { executionTarget: 'sandbox' };
    const { rerender } = renderHook(
      ({ contextKey, inputMessage }: { contextKey: string; inputMessage: string }) =>
        useWakeManagedDeviceOnTyping({ agentId: 'agt_1', contextKey, inputMessage }),
      { initialProps: { contextKey: 'agt_1_tpc_sandbox', inputMessage: '' } },
    );

    // Type in the sandbox conversation (no target device).
    rerender({ contextKey: 'agt_1_tpc_sandbox', inputMessage: 'draft in sandbox' });
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();

    // Switch to a topic bound to a sleeping cloud machine (with an existing draft or empty input).
    currentAgencyConfig = { boundDeviceId: 'cloud-1', executionTarget: 'device' };
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: 'hydrated old draft' });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();

    // Typing fresh text in the cloud-bound topic now triggers pre-warm.
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: 'hydrated old draft!' });
    await waitFor(() => expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1));
  });

  it('ignores an asynchronously restored stored draft after topic switch and wakes only on subsequent typing', async () => {
    saveDraft('agt_1_tpc_cloud', { root: { children: [{ text: 'restored draft' }] } });
    currentAgencyConfig = { executionTarget: 'sandbox' };

    const { rerender } = renderHook(
      ({ contextKey, inputMessage }: { contextKey: string; inputMessage: string }) =>
        useWakeManagedDeviceOnTyping({ agentId: 'agt_1', contextKey, inputMessage }),
      { initialProps: { contextKey: 'agt_1_tpc_sandbox', inputMessage: 'typed in sandbox' } },
    );

    // First render after topic switch still carries the previous topic's inputMessage (or ''),
    // before useChatInputDraft cleans the document and restores the saved Lexical JSON draft.
    currentAgencyConfig = { boundDeviceId: 'cloud-1', executionTarget: 'device' };
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: 'typed in sandbox' });
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: '' });

    // useChatInputDraft finishes writing the stored draft and publishes its markdown.
    recordHydratedDraft('agt_1_tpc_cloud', 'restored draft');
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: 'restored draft' });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();

    // Appending fresh user text to the restored draft wakes the sleeping cloud machine once.
    rerender({ contextKey: 'agt_1_tpc_cloud', inputMessage: 'restored draft!' });
    await waitFor(() => expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1));
  });
});
