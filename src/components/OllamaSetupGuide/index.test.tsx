import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SetupGuide from './index';

const getPlatformMock = vi.hoisted(() => vi.fn(() => 'Mac OS'));

vi.mock('@/utils/platform', () => ({
  getPlatform: getPlatformMock,
}));

vi.mock('@/components/LobeIcons', () => ({
  ProviderCombine: () => null,
}));

describe('OllamaSetupGuide', () => {
  beforeEach(() => {
    getPlatformMock.mockReturnValue('Mac OS');
  });

  it.each([
    ['Mac OS', 'macOS'],
    ['Windows', 'OllamaSetupGuide.install.windowsTab'],
    ['Linux', 'Linux'],
  ])('opens the %s instructions by default', (os, expectedTab) => {
    getPlatformMock.mockReturnValue(os);

    render(<SetupGuide />);

    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent(expectedTab);
  });
});
