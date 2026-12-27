/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Search from './index';

vi.mock('../../components/EngineAvatar', () => ({
  EngineAvatarGroup: () => <span data-testid={'engines'} />,
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: { openToolUI: () => void }) => unknown) =>
    selector({ openToolUI: vi.fn() }),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatToolSelectors: {
    isSearXNGSearching: () => () => false,
  },
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: { openInBrowserTab: () => void }) => unknown) =>
    selector({ openInBrowserTab: vi.fn() }),
}));

vi.mock('@/components/WebFavicon', () => ({
  default: () => <span data-testid={'favicon'} />,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.split('.').at(-1) || key }),
}));

const searchBarMock = vi.hoisted(() => ({
  props: undefined as Record<string, unknown> | undefined,
}));

vi.mock('../../components/SearchBar', () => ({
  default: (props: Record<string, unknown>) => {
    searchBarMock.props = props;
    return <div data-testid={'search-bar'} />;
  },
}));

const renderResults = (results: any[]) =>
  render(
    <Search
      args={{ query: 'red fox' }}
      content={''}
      messageId={'message-1'}
      pluginState={{ costTime: 1, query: 'red fox', resultNumbers: results.length, results }}
    />,
  );

describe('Search render', () => {
  beforeEach(() => {
    searchBarMock.props = undefined;
  });

  afterEach(() => cleanup());

  it('shows a thumbnail and retries imgSrc before showing a placeholder', () => {
    const { container } = renderResults([
      {
        category: 'images',
        content: 'A red fox',
        engines: ['deepseek'],
        imgSrc: 'https://search-image.deepseeksvc.com/fox.png',
        parsedUrl: 'example.com',
        score: 2,
        thumbnail: 'https://search-image.deepseeksvc.com/fox-thumb.png',
        title: 'Red fox',
        url: 'https://example.com/fox',
      },
    ]);

    const image = screen.getByRole('img', { name: 'Red fox' });
    expect(image.getAttribute('src')).toBe('https://search-image.deepseeksvc.com/fox-thumb.png');

    fireEvent.error(image);

    const retried = screen.getByRole('img', { name: 'Red fox' });
    expect(retried.getAttribute('src')).toBe('https://search-image.deepseeksvc.com/fox.png');

    fireEvent.error(retried);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('search-result-image-placeholder')).toBeTruthy();
    expect(screen.getByText('Red fox')).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/fox');
  });

  it('shows a placeholder when an image result has no usable image URL', () => {
    const { container } = renderResults([
      {
        category: 'images',
        content: 'No preview',
        engines: ['deepseek'],
        parsedUrl: '',
        score: 1,
        title: 'No preview image',
        url: 'https://example.com/no-preview',
      },
    ]);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('search-result-image-placeholder')).toBeTruthy();
    expect(screen.getByText('No preview image')).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/no-preview');
  });

  it('keeps ordinary web results as favicon rows without a thumbnail', () => {
    renderResults([
      {
        category: 'general',
        content: 'Web result',
        engines: ['google'],
        parsedUrl: 'example.com',
        score: 1,
        title: 'Plain web result',
        url: 'https://example.com/plain',
      },
    ]);

    expect(screen.queryByTestId('search-result-image')).toBeNull();
    expect(screen.queryByTestId('search-result-image-placeholder')).toBeNull();
    expect(screen.getByTestId('favicon')).toBeTruthy();
    expect(screen.getByText('Plain web result')).toBeTruthy();
    expect(screen.getByText('example.com')).toBeTruthy();
  });

  it('does not throw when a result has an invalid source URL', () => {
    const { container } = renderResults([
      {
        category: 'images',
        content: 'A red fox',
        engines: ['deepseek'],
        thumbnail: 'https://search-image.deepseeksvc.com/fox-thumb.png',
        title: 'Red fox',
        url: 'not a valid url',
      },
    ]);

    expect(screen.getByRole('img', { name: 'Red fox' }).getAttribute('src')).toBe(
      'https://search-image.deepseeksvc.com/fox-thumb.png',
    );
    expect(screen.getByText('Red fox')).toBeTruthy();
    expect(screen.queryByTestId('favicon')).toBeNull();

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('search-result-image-placeholder')).toBeTruthy();
    expect(screen.getByText('Red fox')).toBeTruthy();
  });

  it('prefers imageAlt over the source page title for display and alt text', () => {
    renderResults([
      {
        category: 'images',
        content: 'A minimal turntable on a wooden table',
        engines: ['deepseek'],
        imageAlt: 'Minimal turntable on a wooden table',
        imgSrc: 'https://search-image.deepseeksvc.com/turntable.png',
        title: 'Exclusive only',
        url: 'https://example.com/turntable',
      },
    ]);

    expect(screen.getByText('Minimal turntable on a wooden table')).toBeTruthy();
    expect(screen.queryByText('Exclusive only')).toBeNull();
    expect(screen.getByAltText('Minimal turntable on a wooden table')).toBeTruthy();
  });

  it('passes saved filters into the edit bar', () => {
    const { container } = render(
      <Search
        content={''}
        messageId={'message-1'}
        pluginState={{ costTime: 1, query: 'red fox', resultNumbers: 0, results: [] }}
        args={{
          query: 'red fox',
          searchCategories: ['images'],
          searchEngines: ['google'],
          searchTimeRange: 'week',
        }}
      />,
    );

    fireEvent.click(container.querySelector('button')!);

    expect(searchBarMock.props).toMatchObject({
      defaultCategories: ['images'],
      defaultEngines: ['google'],
      defaultQuery: 'red fox',
      defaultTimeRange: 'week',
    });
  });

  it('hides the text-only edit entry for image-to-image searches', () => {
    const { container } = render(
      <Search
        args={{ image: { url: 'https://example.com/ref.png' }, query: '' }}
        content={''}
        messageId={'message-1'}
        pluginState={{ costTime: 1, query: '', resultNumbers: 0, results: [] }}
      />,
    );

    expect(container.querySelector('button')).toBeNull();
    expect(screen.queryByTestId('search-bar')).toBeNull();
  });
});
