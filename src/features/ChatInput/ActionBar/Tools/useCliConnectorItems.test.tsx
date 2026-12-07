import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ state: 'none' }));

vi.mock('@/features/Connectors/FeishuCliConnect', () => ({
  useFeishuCliConnection: () => connection,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      key === 'tools.cliConnectors.feishu.title' ? '飞书' : (options?.defaultValue ?? key),
  }),
}));

const { useCliConnectorItems } = await import('./useCliConnectorItems');

const render = () => renderHook(() => useCliConnectorItems((input) => input)).result.current;

describe('useCliConnectorItems', () => {
  beforeEach(() => {
    connection.state = 'none';
  });

  it('lists Feishu once the user has connected it, under its localized name', () => {
    connection.state = 'connected';

    const [item, ...rest] = render();
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ id: 'feishu', title: '飞书' });
    expect(item.searchText).toContain('Feishu');
  });

  it.each(['none', 'pending', 'expired'])('lists nothing while Feishu is %s', (state) => {
    connection.state = state;

    expect(render()).toEqual([]);
  });
});
