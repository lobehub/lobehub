import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { INSERT_ACTION_TAG_COMMAND } from '../../InputEditor/ActionTag/command';
import { useVaultMenuItem } from './useVaultMenuItem';

const creds = vi.hoisted(() => ({
  value: {
    data: [] as { key: string; name: string; ownerDisplayName?: string; ownerType?: string }[],
    error: undefined as unknown,
    isLoading: false,
  },
}));
const createModal = vi.hoisted(() => vi.fn());
const editor = vi.hoisted(() => ({ dispatchCommand: vi.fn(), focus: vi.fn() }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/hooks/useScopedCreds', () => ({
  refreshScopedCreds: vi.fn(),
  useCredsForContext: () => creds.value,
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));
vi.mock('@/business/client/hooks/useIsWorkspaceViewer', () => ({
  useIsWorkspaceViewer: () => false,
}));
vi.mock('@/features/Settings/creds/features/CreateCredModal', () => ({
  createCreateCredModal: createModal,
}));
vi.mock('@/features/Settings/creds/features/useCredsApi', () => ({
  personalCredsApi: { scope: 'personal' },
  workspaceCredsApi: { scope: 'workspace' },
}));
vi.mock('../../store', () => ({
  useChatInputStore: (selector: (state: { editor: typeof editor }) => unknown) =>
    selector({ editor }),
}));
vi.mock('../components/SubmenuChevron', () => ({ default: () => null }));

const childKeys = (item: any) =>
  (item.children as any[]).map((child) => (child.type === 'divider' ? '---' : child.key));

describe('useVaultMenuItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    creds.value = { data: [], error: undefined, isLoading: false };
  });

  it('lists the saved credentials, then a way to create one', () => {
    creds.value.data = [
      { key: 'github', name: 'GitHub Token' },
      { key: 'openai', name: 'OpenAI', ownerType: 'organization' },
    ];
    const { result } = renderHook(() => useVaultMenuItem(vi.fn()));

    expect(childKeys(result.current)).toEqual([
      'credential-github',
      'credential-openai',
      '---',
      'vault-new',
    ]);
  });

  it('only offers credentials enabled for the current agent', () => {
    creds.value.data = [
      { key: 'a', name: 'First' },
      { key: 'b', name: 'Second' },
    ];
    const { result, rerender } = renderHook((keys: string[]) => useVaultMenuItem(vi.fn(), keys), {
      initialProps: ['a'],
    });
    expect(childKeys(result.current)).toEqual(['credential-b', '---', 'vault-new']);
    rerender(['a', 'b']);
    expect((result.current as any).children[0].label).toBe('creds.agent.noneEnabled');
    rerender([]);
    expect(childKeys(result.current)).toContain('credential-a');
  });

  it('puts the picked credential in the message as a chip, by key', () => {
    creds.value.data = [{ key: 'github', name: 'GitHub Token' }];
    const close = vi.fn();
    const { result } = renderHook(() => useVaultMenuItem(close));

    (result.current as any).children[0].onClick();

    expect(close).toHaveBeenCalled();
    expect(editor.dispatchCommand).toHaveBeenCalledWith(INSERT_ACTION_TAG_COMMAND, {
      category: 'credential',
      label: 'GitHub Token',
      skipIfExists: true,
      type: 'github',
    });
  });

  it('says the vault is empty and still offers to create a credential', () => {
    const { result } = renderHook(() => useVaultMenuItem(vi.fn()));

    expect(childKeys(result.current)).toEqual(['vault-empty', '---', 'vault-new']);

    const created = (result.current as any).children.at(-1);
    created.onClick();
    expect(createModal).toHaveBeenCalledWith(
      expect.objectContaining({ credsApi: { scope: 'personal' }, type: 'kv-env' }),
    );
  });
});
