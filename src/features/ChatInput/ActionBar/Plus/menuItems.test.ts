import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type ActionDropdownMenuItems } from '../components/ActionDropdown';
import {
  useGroupPlusMenuItems,
  useLauncherPlusMenuItems,
  useMainPlusMenuItems,
  useMobilePlusMenuItems,
} from './index';

vi.mock('@/utils/client/switchLang', () => ({ switchLang: vi.fn() }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/features/LibraryModal', () => ({ openAttachKnowledgeModal: vi.fn() }));
vi.mock('@/hooks/useMediaUploadAbility', () => ({
  useMediaUploadAbility: () => ({
    canUploadAudio: true,
    canUploadImage: true,
    canUploadVideo: true,
  }),
}));
vi.mock('@/hooks/useModelSupportToolUse', () => ({ useModelSupportToolUse: () => true }));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: object) => unknown) =>
    selector({
      agentMap: { agt_home: { chatConfig: { disabledCredentialKeys: ['reports'] } } },
    }),
}));
vi.mock('@/store/agent/selectors', () => ({ agentSelectors: { isAgentModeEnabled: () => true } }));
vi.mock('@/store/serverConfig', () => ({
  featureFlagsSelectors: () => ({ enableKnowledgeBase: true }),
  useServerConfigStore: (selector: (state: object) => unknown) => selector({}),
}));

vi.mock('../../hooks/useAgentId', () => ({ useAgentId: () => 'agt_home' }));
vi.mock('../../hooks/useChatInputResourceAccess', () => ({
  useChatInputResourceAccess: () => ({ canConfigureResource: true }),
}));
vi.mock('../../hooks/useChatInputUpload', () => ({ useChatInputUpload: () => vi.fn() }));
vi.mock('../../hooks/useEffectiveModel', () => ({
  useEffectiveModel: () => ({ model: 'model', provider: 'provider' }),
}));
vi.mock('../../hooks/useLargeFileLocalPath', () => ({
  useLargeFileLocalPath: () => (files: File[]) => files,
}));
const chatInputState = { editor: undefined, setShowTypoBar: vi.fn(), showTypoBar: false };
vi.mock('../../store', () => ({
  useChatInputStore: (selector: (state: typeof chatInputState) => unknown) =>
    selector(chatInputState),
}));
const vaultMenuItem = vi.hoisted(() => vi.fn(() => ({ key: 'vault', label: 'plus.vault.title' })));
vi.mock('./useVaultMenuItem', () => ({ useVaultMenuItem: vaultMenuItem }));
vi.mock('./usePopupToolsMenuItem', () => ({
  usePopupToolsMenuItem: () => ({ children: [], key: 'tools' }),
}));
vi.mock('../Params/Controls', () => ({ default: () => null }));
vi.mock('../Knowledge/useControls', () => ({
  useControls: () => ({ enabledCount: 0, footer: undefined, items: [] }),
}));

const rowKeys = (items: ActionDropdownMenuItems) =>
  items.flatMap((item) => (item && 'key' in item && item.type !== 'divider' ? [item.key] : []));

describe('Plus menu items', () => {
  // ROOT CAUSE: Home mounted the conversation's `+`. Its Tools, Skills and
  // Advanced params rows only open the working sidebar, which Home does not
  // mount, so clicking them did nothing; its knowledge rows toggled the store's
  // active agent instead of the one selected on Home.
  it('offers a new-conversation composer only the rows that act on the message', () => {
    const { result } = renderHook(() => useLauncherPlusMenuItems({ close: vi.fn() }));

    expect(rowKeys(result.current)).toEqual(['upload-file-or-image', 'set-topic-goal', 'typo']);
  });

  // A group is many agents: a tools, knowledge or params row would silently
  // configure the supervisor alone.
  it('offers a group chat no row that configures an agent', () => {
    const { result } = renderHook(() => useGroupPlusMenuItems({ close: vi.fn() }));

    expect(vaultMenuItem).toHaveBeenLastCalledWith(expect.any(Function), ['reports']);
    expect(rowKeys(result.current)).toEqual([
      'upload-file-or-image',
      'vault',
      'set-topic-goal',
      'typo',
    ]);
  });

  it('keeps the conversation rows on a conversation composer', () => {
    const { result } = renderHook(() => useMainPlusMenuItems({ close: vi.fn() }));

    expect(vaultMenuItem).toHaveBeenCalledWith(expect.any(Function), ['reports']);
    expect(rowKeys(result.current)).toEqual([
      'attachments',
      'tools',
      'skills',
      'vault',
      'set-topic-goal',
      'typo',
      'params',
    ]);
  });

  // ROOT CAUSE: a phone mounts no working sidebar either, so the rows that only
  // open it did nothing there.
  it('opens tools and params in place on a phone and leaves out the sidebar-only row', () => {
    const close = vi.fn();
    const onOpenParams = vi.fn();
    const { result } = renderHook(() => useMobilePlusMenuItems({ close, onOpenParams }));

    expect(rowKeys(result.current)).toEqual([
      'attachments',
      'tools',
      'vault',
      'set-topic-goal',
      'typo',
      'params',
    ]);
    expect(
      result.current.find((item) => item && 'children' in item && item.key === 'tools'),
    ).toBeTruthy();

    const params = result.current.find((item) => item && 'key' in item && item.key === 'params');
    (params as { onClick: () => void }).onClick();
    expect(close).toHaveBeenCalled();
    expect(onOpenParams).toHaveBeenCalled();
  });
});
