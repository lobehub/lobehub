/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import SearchItem from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.split('.').at(-1) || key }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: { openInBrowserTab: () => void }) => unknown) =>
    selector({ openInBrowserTab: vi.fn() }),
}));

vi.mock('@/components/WebFavicon', () => ({
  default: () => <span data-testid="favicon" />,
}));

describe('SearchItem', () => {
  afterEach(() => cleanup());

  it('shows a thumbnail for image results and retries imgSrc before the favicon', () => {
    const { container } = render(
      <SearchItem
        category={'images'}
        content={'A red fox'}
        engines={['deepseek']}
        imgSrc={'https://search-image.deepseeksvc.com/fox.png'}
        parsedUrl={'example.com'}
        score={2}
        thumbnail={'https://search-image.deepseeksvc.com/fox-thumb.png'}
        title={'Red fox'}
        url={'https://example.com/fox'}
      />,
    );

    const image = container.querySelector('img[alt="Red fox"]')!;
    expect(image.getAttribute('src')).toBe('https://search-image.deepseeksvc.com/fox-thumb.png');
    expect(screen.getByText('A red fox')).toBeTruthy();

    fireEvent.error(image);

    const retried = container.querySelector('img[alt="Red fox"]')!;
    expect(retried.getAttribute('src')).toBe('https://search-image.deepseeksvc.com/fox.png');

    fireEvent.error(retried);

    expect(container.querySelector('img[alt="Red fox"]')).toBeNull();
    expect(screen.getByTestId('favicon')).toBeTruthy();
    expect(screen.getByText('Red fox')).toBeTruthy();
  });

  it('falls back to the favicon when only a thumbnail is available and it fails', () => {
    const { container } = render(
      <SearchItem
        category={'images'}
        content={'A red fox'}
        engines={['deepseek']}
        parsedUrl={'example.com'}
        score={2}
        thumbnail={'https://search-image.deepseeksvc.com/fox-thumb.png'}
        title={'Red fox'}
        url={'https://example.com/fox'}
      />,
    );

    fireEvent.error(container.querySelector('img[alt="Red fox"]')!);

    expect(container.querySelector('img[alt="Red fox"]')).toBeNull();
    expect(screen.getByTestId('favicon')).toBeTruthy();
  });

  it('does not render a thumbnail for ordinary web results', () => {
    const { container } = render(
      <SearchItem
        category={'general'}
        content={'Web result'}
        engines={['google']}
        parsedUrl={'example.com'}
        score={1}
        title={'Plain web result'}
        url={'https://example.com/plain'}
      />,
    );

    expect(container.querySelector('img[alt="Plain web result"]')).toBeNull();
    expect(screen.getByText('Plain web result')).toBeTruthy();
  });
});
