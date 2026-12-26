import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import MainMenu from './MainMenu';

const { commandItem, translate } = vi.hoisted(() => ({
  commandItem: vi.fn<(props: { keywords?: string[]; value: string }) => null>(() => null),
  translate: vi.fn<(key: string) => string>(),
}));

vi.mock('cmdk', () => ({ Command: { Group: 'div' } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@/components/FeedbackModal', () => ({ openFeedbackModal: vi.fn() }));
vi.mock('@/config/routes', () => ({ getNavigableRoutes: () => [], getRouteById: vi.fn() }));
vi.mock('@/const/url', () => ({ FEEDBACK: '' }));
vi.mock('@/features/Dashboard/hooks/useDashboardFeature', () => ({
  useHomeDashboardFeature: () => ({ enabled: false }),
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/store/chat', () => ({ useChatStore: () => false }));
vi.mock('@/store/chat/selectors', () => ({ topicSelectors: { isNewTopicSendInFlight: vi.fn() } }));
vi.mock('./CommandMenuContext', () => ({
  useCommandMenuContext: () => ({ menuContext: 'general', pathname: '/', search: '' }),
}));
vi.mock('./components', () => ({ CommandItem: commandItem }));
vi.mock('./ContextCommands', () => ({ default: () => null }));
vi.mock('./useCommandMenu', () => ({ useCommandMenu: () => ({}) }));
vi.mock('./utils/context', () => ({ stripWorkspacePrefix: (path: string) => path }));

describe('MainMenu', () => {
  it.each([
    ['cmdk.newAgentTeam', 'create new agent team', 'Create new group'],
    ['cmdk.newAgentTeam', 'create new agent team', '新建助理团队'],
    ['cmdk.newLibrary', 'create new library', 'Create new knowledge base'],
    ['cmdk.newLibrary', 'create new library', '新建知识库'],
  ])('indexes %s (%s) by its translated label: %s', (key, value, label) => {
    commandItem.mockClear();
    translate.mockImplementation((name) => (name === key ? label : name));

    render(<MainMenu />);

    const item = commandItem.mock.calls.find(([props]) => props.value === value)?.[0];
    expect(item).toMatchObject({ children: label, keywords: [label] });
  });
});
