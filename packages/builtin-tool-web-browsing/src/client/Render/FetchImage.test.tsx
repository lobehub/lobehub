/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import FetchImage from './FetchImage';

const renderFetchImage = (props: Record<string, unknown> = {}) =>
  render(<FetchImage args={{}} content={''} messageId={'message-1'} {...(props as any)} />);

describe('FetchImage render', () => {
  afterEach(() => cleanup());

  it('renders attached images in the order they were returned', () => {
    renderFetchImage({
      pluginState: {
        images: [
          { fileId: 'file_1', mediaType: 'image/png', url: 'https://app/f/1' },
          { fileId: 'file_2', mediaType: 'image/jpeg', url: 'https://app/f/2' },
        ],
      },
    });

    const images = screen.getAllByRole('img');
    expect(images).toHaveLength(2);
    expect(images[0].getAttribute('src')).toBe('https://app/f/1');
    expect(images[1].getAttribute('src')).toBe('https://app/f/2');
  });

  it('shows concise failure text when no images are attached', () => {
    renderFetchImage({
      content:
        'Viewed 0 image(s):\n[1] https://example.com/a.png -> failed: unsupported image format',
    });

    expect(screen.getByText(/unsupported image format/)).toBeTruthy();
  });

  it('renders nothing when there are no images and no content', () => {
    const { container } = renderFetchImage({ content: '' });

    expect(container.firstChild).toBeNull();
  });

  it('treats a malformed pluginState images value as no images', () => {
    renderFetchImage({
      content: 'Viewed 0 image(s):\n[1] https://example.com/a.png -> failed: HTTP 404',
      pluginState: { images: 'not-an-array' },
    });

    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText(/HTTP 404/)).toBeTruthy();
  });

  it('shows failure text when pluginState carries an empty image list', () => {
    renderFetchImage({
      content: 'Viewed 0 image(s):\n[1] https://example.com/a.png -> failed: HTTP 404',
      pluginState: { images: [] },
    });

    expect(screen.getByText(/HTTP 404/)).toBeTruthy();
  });
});
