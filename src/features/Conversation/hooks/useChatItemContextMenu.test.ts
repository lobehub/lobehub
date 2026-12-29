import { act, renderHook } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatItemContextMenu } from './useChatItemContextMenu';

const MSG_CONTENT_CLASSNAME = 'msg-content';

const mocks = vi.hoisted(() => ({
  go: false,
  allowed: true,
  context: {} as Record<string, any>,
  copyToClipboard: vi.fn(),
  messages: {} as Record<string, any>,
  forkTopic: vi.fn(),
  openShareMessageModal: vi.fn(),
  showContextMenu: vi.fn(),
}));

vi.mock('@/features/Conversation/ChatItem/components/MessageContent', () => ({
  MSG_CONTENT_CLASSNAME: 'msg-content',
}));
vi.mock('@/features/Conversation/Error/heterogeneous', () => ({
  resolveHeteroErroredStepId: () => undefined,
}));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  copyToClipboard: mocks.copyToClipboard,
  toast: { success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: mocks.allowed }) }));
vi.mock('@/hooks/useLoopBinding', () => ({ useLoopBinding: () => mocks.go }));
vi.mock('@/libs/contextMenu', () => ({ showContextMenu: mocks.showContextMenu }));
vi.mock('@/store/chat', () => {
  const chatState = { forkTopic: mocks.forkTopic, messageOperationMap: {}, operations: {} };
  return {
    useChatStore: Object.assign((selector: (s: object) => unknown) => selector(chatState), {
      getState: () => chatState,
    }),
  };
});
vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: { findRootRuntimeOperation: () => () => undefined },
}));
vi.mock('@/store/session', () => ({ useSessionStore: () => false }));
vi.mock('@/store/session/selectors', () => ({ sessionSelectors: {} }));
vi.mock('@/store/user', () => ({ useUserStore: () => false }));
vi.mock('@/store/user/selectors', () => ({ userGeneralSettingsSelectors: {} }));

vi.mock('../components/ShareMessageModal', () => ({
  openShareMessageModal: mocks.openShareMessageModal,
}));
vi.mock('./useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: true }),
}));
vi.mock('./useChatListActionsBar', () => {
  const item = (key: string) => ({ key, label: key });
  return {
    useChatListActionsBar: () => ({
      branching: item('branching'),
      collapse: item('collapse'),
      copy: item('copy'),
      del: item('del'),
      delAndRegenerate: item('delAndRegenerate'),
      divider: { type: 'divider' },
      edit: item('edit'),
      expand: item('expand'),
      fork: item('fork'),
      regenerate: item('regenerate'),
      share: item('share'),
      translate: item('translate'),
    }),
  };
});
vi.mock('../store', async () => {
  const { dataSelectors } = await import('../store/slices/data/selectors');
  const state = () => ({
    context: { agentId: 'agent-1', topicId: 'topic-1', ...mocks.context },
    hooks: {},
    displayMessages: Object.values(mocks.messages),
    compressedHistoryPages: {},
    skipFetch: false,
  });
  const alwaysFalse = () => () => false;

  return {
    contextSelectors: { agentId: () => 'agent-1' },
    createStore: vi.fn(),
    dataSelectors,
    messageStateSelectors: {
      hasThreadBySourceMsgId: alwaysFalse,
      isMessageCollapsed: alwaysFalse,
      isMessageRegenerating: alwaysFalse,
      isThreadMode: () => false,
    },
    useConversationStore: (selector: (s: object) => unknown) => selector(state()),
    useConversationStoreApi: () => ({ getState: state }),
  };
});

/** Right-clicks the message and returns the items the menu opened with. */
const openMenu = (id: string, inner?: Element, disableEditing?: boolean) => {
  const { result } = renderHook(() =>
    useChatItemContextMenu({ disableEditing, id, inPortalThread: false, topic: 'topic-1' }),
  );

  const target = document.createElement('div');
  target.className = MSG_CONTENT_CLASSNAME;
  if (inner) target.append(inner);
  document.body.append(target);

  act(() => {
    result.current.handleContextMenu({
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      target: inner ?? target,
    } as unknown as MouseEvent<HTMLDivElement>);
  });

  target.remove();

  return mocks.showContextMenu.mock.calls.at(-1)?.[0] as {
    children?: { disabled?: boolean; key: string; onClick: () => void }[];
    disabled?: boolean;
    key?: string;
    onClick?: any;
    type?: string;
  }[];
};

const rightClickAndChoose = (id: string, key: string) => {
  const items = openMenu(id);
  const item = items.find((menuItem) => menuItem.key === key);
  expect(item).toBeDefined();

  act(() => {
    item!.onClick({ key, keyPath: [key] });
  });
};

it.each([
  [true, 'result'],
  [false, 'reply'],
])('forks a reply that hosts a steered continuation (Go topic: %s)', async (go, anchor) => {
  mocks.go = go;
  mocks.messages = {
    reply: { id: 'reply', role: 'assistant', content: 'first' },
    steer: { id: 'steer', role: 'user', metadata: { steer: true } },
    answer: {
      id: 'answer',
      role: 'assistantGroup',
      children: [{ id: 'call', tools: [{ result_msg_id: 'result' }] }],
    },
  };
  rightClickAndChoose('reply', 'fork');
  await vi.waitFor(() => expect(mocks.forkTopic).toHaveBeenLastCalledWith(anchor));
});

describe('useChatItemContextMenu share', () => {
  beforeEach(() => {
    mocks.openShareMessageModal.mockClear();
    mocks.showContextMenu.mockClear();
    mocks.messages = {};
  });

  it('opens the share modal for a multi-step reply', async () => {
    const group = {
      children: [
        { content: 'Let me draw it.', id: 'step-1', tools: [] },
        { content: 'Here is the picture.', id: 'step-2', imageList: [] },
      ],
      content: '',
      id: 'step-1',
      role: 'assistantGroup',
    };
    mocks.messages = { 'step-1': group };

    rightClickAndChoose('step-1', 'share');

    await vi.waitFor(() => expect(mocks.openShareMessageModal).toHaveBeenCalledTimes(1));
    expect(mocks.openShareMessageModal.mock.calls[0][0]).toBe(group);
  });

  it('still opens the share modal for a single reply', async () => {
    const reply = { content: 'Hi there', id: 'msg-1', role: 'assistant' };
    mocks.messages = { 'msg-1': reply };

    rightClickAndChoose('msg-1', 'share');

    await vi.waitFor(() => expect(mocks.openShareMessageModal).toHaveBeenCalledTimes(1));
    expect(mocks.openShareMessageModal.mock.calls[0][0]).toBe(reply);
  });
});

describe('useChatItemContextMenu read-only', () => {
  it('offers nothing that would change the message', () => {
    mocks.messages = { 'msg-1': { content: 'Hi there', id: 'msg-1', role: 'assistant' } };
    const changes = (disableEditing: boolean) =>
      openMenu('msg-1', undefined, disableEditing)
        .map(({ key }) => key)
        .filter((key) => ['del', 'edit', 'regenerate', 'share'].includes(key ?? ''));

    expect(changes(false)).not.toEqual([]);
    expect(changes(true)).toEqual([]);
    expect(openMenu('msg-1', undefined, true).map(({ key }) => key)).toContain('copy');
  });
});

describe('useChatItemContextMenu ids', () => {
  const reply = {
    content: 'Hi there',
    id: 'msg-1',
    metadata: { operationId: 'op-1' },
    role: 'assistant',
  };
  const keys = (items: { key?: string; type?: string }[]) =>
    items.map((item) => item.key ?? item.type);

  beforeEach(() => {
    mocks.allowed = true;
    mocks.context = {};
    mocks.copyToClipboard.mockClear();
    mocks.showContextMenu.mockClear();
    mocks.messages = {};
  });

  it('nests both ids under Advanced on a reply that ended on text', async () => {
    mocks.messages = { 'msg-1': reply };

    const advanced = openMenu('msg-1').find((item) => item.key === 'advanced');

    expect(advanced?.children?.map((child) => child.key)).toEqual([
      'copyMessageId',
      'copyOperationId',
    ]);
    await act(async () => advanced!.children![1].onClick());
    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-1');
  });

  it('lists the ids of the last step directly when the reply stopped on a tool call', async () => {
    mocks.messages = {
      'step-1': {
        children: [
          { content: 'Looking', id: 'step-1' },
          { content: '', id: 'step-2', tools: [{ id: 't1' }] },
        ],
        content: '',
        id: 'step-1',
        role: 'assistantGroup',
      },
    };

    const items = openMenu('step-1');

    expect(keys(items)).not.toContain('advanced');
    // No operation is known for this one: same menu, entry disabled.
    expect(items.find((item) => item.key === 'copyOperationId')?.disabled).toBe(true);
    await act(async () => items.find((item) => item.key === 'copyMessageId')!.onClick());
    expect(mocks.copyToClipboard).toHaveBeenCalledWith('step-2');
  });

  it('lists them directly, before Delete, on a failed reply', () => {
    mocks.messages = { 'msg-1': { ...reply, error: { type: 'x' } } };

    const order = keys(openMenu('msg-1'));

    expect(order.indexOf('copyMessageId')).toBeGreaterThan(-1);
    expect(order.indexOf('copyOperationId')).toBeLessThan(order.indexOf('del'));
  });

  /** @example Right-clicking the warning icon of an error card. */
  it('opens on an icon inside the message', () => {
    mocks.messages = { 'msg-1': { ...reply, error: { type: 'x' } } };
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    // What browsers return; happy-dom hands back a plain string.
    Object.defineProperty(icon, 'className', { value: { baseVal: '' } });

    expect(keys(openMenu('msg-1', icon))).toContain('copyOperationId');
  });

  it('leaves the native menu to a field inside the message', () => {
    mocks.messages = { 'msg-1': { ...reply, error: { type: 'x' } } };

    openMenu('msg-1', document.createElement('input'));

    expect(mocks.showContextMenu).not.toHaveBeenCalled();
  });

  it('offers only the message id on a user message', () => {
    mocks.messages = { 'msg-1': { ...reply, role: 'user' } };

    const advanced = openMenu('msg-1').find((item) => item.key === 'advanced');

    expect(advanced?.children?.map((child) => child.key)).toEqual(['copyMessageId']);
  });

  it('keeps the ids for a viewer but not for a share visitor', () => {
    mocks.messages = { 'msg-1': reply };
    mocks.allowed = false;
    expect(keys(openMenu('msg-1'))).toEqual(['copy', 'divider', 'advanced']);

    mocks.context = { topicShareId: 'share-1' };
    expect(keys(openMenu('msg-1'))).toEqual(['copy']);
  });
});
