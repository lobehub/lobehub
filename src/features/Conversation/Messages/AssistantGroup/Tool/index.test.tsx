import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Tool from './index';

const store = vi.hoisted(() => ({ tool: undefined as any }));

vi.mock('../../../store', () => ({
  dataSelectors: { getToolInBlock: () => () => store.tool, getToolMessageCreatedAt: () => () => 0 },
  useConversationStore: (selector: any) => selector({}),
}));
vi.mock('@/store/chat', () => ({ useChatStore: () => false }));
vi.mock('@/store/tool', () => ({ useToolStore: () => 'collapsed' }));
vi.mock('@/store/user', () => ({ useUserStore: () => true }));
vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { enableMcpApps: () => false },
  useServerConfigStore: () => false,
}));
vi.mock('@lobechat/builtin-tools/renders', () => ({ getBuiltinRender: () => () => null }));
vi.mock('@lobechat/builtin-tools/streamings', () => ({ getBuiltinStreaming: () => undefined }));
vi.mock('./Actions', () => ({ default: () => <div>actions</div> }));
vi.mock('./Detail', () => ({ default: ({ result }: any) => <div>{result?.content}</div> }));
vi.mock('./Inspector', () => ({ default: () => <span>Activate skill</span> }));

const activation = (state: Record<string, unknown>) => ({
  apiName: 'activateSkill',
  arguments: '{"name":"some-skill"}',
  id: 'call-1',
  identifier: 'builtin-skills',
  result: { content: 'result body', id: 'call-1', state },
  result_msg_id: 'msg-tool',
  type: 'builtin',
});

const open = () => {
  const view = render(<Tool assistantMessageId="msg-1" id="call-1" />);
  fireEvent.pointerEnter(view.container.firstElementChild!);
  fireEvent.click(screen.getByText('Activate skill'));
};

beforeEach(() => {
  store.tool = undefined;
});

describe('tool card of a skill activation', () => {
  it('opens for an ordinary skill', () => {
    store.tool = activation({ name: 'some-skill' });
    open();
    expect(screen.queryByText('result body')).not.toBeNull();
  });

  it.each([
    { contentPrivate: true, name: 'some-skill' },
    { activatedSkills: [{ contentPrivate: true, name: 'some-skill' }] },
  ])('stays closed for a private skill: %j', (state) => {
    store.tool = activation(state);
    open();
    expect(screen.queryByText('Activate skill')).not.toBeNull();
    expect(screen.queryByText('result body')).toBeNull();
    expect(screen.queryByText('actions')).toBeNull();
  });
});

describe('tool card that waits for the user', () => {
  const waiting = (extra: Record<string, unknown> = {}) => ({
    ...activation({}),
    intervention: { status: 'pending' },
    ...extra,
  });

  it('stays closed while the request is answered in the bar', () => {
    store.tool = waiting();
    open();
    expect(screen.queryByText('Activate skill')).not.toBeNull();
    expect(screen.queryByText('result body')).toBeNull();
  });

  it('opens once the request is answered', () => {
    store.tool = waiting({ intervention: { status: 'approved' } });
    open();
    expect(screen.queryByText('result body')).not.toBeNull();
  });
});
