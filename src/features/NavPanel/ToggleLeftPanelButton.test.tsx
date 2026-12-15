import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobileNavDrawerContext } from './MobileDrawerContext';
import ToggleLeftPanelButton from './ToggleLeftPanelButton';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (s: unknown) => unknown) => selector({ toggleLeftPanel: vi.fn() }),
}));
vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: { showLeftPanel: () => true },
}));
vi.mock('@/store/user', () => ({ useUserStore: () => undefined }));
vi.mock('@/store/user/selectors', () => ({
  settingsSelectors: { getHotkeyById: () => () => '' },
}));
vi.mock('@/styles/density', () => ({ useHeaderActionSize: () => 'small' }));
vi.mock('./useShowLeftPanel', () => ({ useIsFullscreenRoute: () => false }));

describe('ToggleLeftPanelButton drawerOnly', () => {
  it('renders nothing on desktop, where the panel collapses by dragging its edge', () => {
    const { container } = render(<ToggleLeftPanelButton drawerOnly />);
    expect(container.firstChild).toBeNull();
  });

  it('keeps the close button inside the mobile drawer', () => {
    render(
      <MobileNavDrawerContext value={() => {}}>
        <ToggleLeftPanelButton drawerOnly />
      </MobileNavDrawerContext>,
    );
    expect(screen.getByRole('button')).toBeTruthy();
  });
});
