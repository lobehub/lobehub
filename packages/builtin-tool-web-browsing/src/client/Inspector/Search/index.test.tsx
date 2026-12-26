/**
 * @vitest-environment happy-dom
 */
import type { SearchQuery } from '@lobechat/types';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SearchInspector } from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.split('.').at(-1) || key }),
}));

const renderInspector = (args: SearchQuery) =>
  render(<SearchInspector apiName={'search'} args={args} identifier={'lobe-web-browsing'} />);

describe('SearchInspector', () => {
  afterEach(() => cleanup());

  it('labels image-to-image search and shows a placeholder when the query is empty', () => {
    renderInspector({ image: { url: 'https://example.com/ref.png' }, query: '' });

    expect(screen.getByText('imageToImage')).toBeTruthy();
    expect(screen.getByText('byReferenceImage')).toBeTruthy();
  });

  it('labels text-to-image search and keeps the query', () => {
    renderInspector({ query: 'red fox', searchCategories: ['images'] });

    expect(screen.getByText('textToImage')).toBeTruthy();
    expect(screen.getByText('red fox')).toBeTruthy();
  });

  it('shows the query with the image-to-image label when present', () => {
    renderInspector({ image: { url: 'https://example.com/ref.png' }, query: 'red fox' });

    expect(screen.getByText('imageToImage')).toBeTruthy();
    expect(screen.getByText('red fox')).toBeTruthy();
    expect(screen.queryByText('byReferenceImage')).toBeNull();
  });

  it('renders only the query for ordinary web search without a label prefix', () => {
    renderInspector({ query: 'plain search term' });

    expect(screen.getByText('search')).toBeTruthy();
    expect(screen.getByText('plain search term')).toBeTruthy();
    expect(screen.queryByText('imageToImage')).toBeNull();
    expect(screen.queryByText('textToImage')).toBeNull();
  });

  it('renders no subject for an empty ordinary web search', () => {
    renderInspector({ query: '' });

    expect(screen.getByText('search')).toBeTruthy();
    expect(screen.queryByText('byReferenceImage')).toBeNull();
  });
});
