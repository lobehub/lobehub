/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LobehubSkillAccounts from './LobehubSkillAccounts';

const mocks = vi.hoisted(() => ({
  scope: { canManage: true, disconnectNote: undefined, manageReason: undefined as any },
  server: undefined as any,
  supported: true,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./useLobehubSkillScope', () => ({ useLobehubSkillScope: () => mocks.scope }));
vi.mock('@/store/tool', () => ({
  useToolStore: (selector: (state: unknown) => unknown) =>
    selector({
      useFetchLobehubSkillSupportsAccounts: (_: string, enabled: boolean) =>
        enabled && mocks.supported,
    }),
}));
vi.mock('@/store/tool/selectors', () => ({
  lobehubSkillStoreSelectors: { getServerByIdentifier: () => () => mocks.server },
}));

const serverWith = (...names: string[]) => ({
  accounts: names.map((name) => ({ id: name, name })),
  identifier: 'linear',
  isConnected: true,
});
const show = () =>
  render(<LobehubSkillAccounts canEdit identifier={'linear'} label={'Linear'} />).container;
const addButton = () => screen.queryByRole('button', { name: /connector.account.connectAnother/ });

beforeEach(() => {
  mocks.scope = { canManage: true, disconnectNote: undefined, manageReason: undefined };
  mocks.server = serverWith('Work');
  mocks.supported = true;
});

describe('LobehubSkillAccounts', () => {
  it('offers another account where Market allows several', () => {
    show();
    expect(screen.getByText('Work')).toBeInTheDocument();
    expect(addButton()).toBeEnabled();
  });

  it('leaves an app with one account as it was on an older Market', () => {
    mocks.supported = false;
    expect(show()).toBeEmptyDOMElement();
  });

  it('still lists several accounts when no more can be added', () => {
    mocks.supported = false;
    mocks.server = serverWith('Work', 'Home');
    show();
    expect(screen.getByText('Home')).toBeInTheDocument();
    expect(addButton()).toBeNull();
  });

  it('shows nothing for a borrowed connection or unknown accounts', () => {
    mocks.server = { ...serverWith('Work', 'Home'), reference: { memberName: 'A' } };
    expect(show()).toBeEmptyDOMElement();
    mocks.server = { identifier: 'linear', isConnected: true };
    expect(show()).toBeEmptyDOMElement();
  });

  it('is read-only for a member who cannot manage the connection', () => {
    mocks.scope.canManage = false;
    show();
    expect(addButton()).toBeDisabled();
  });
});
