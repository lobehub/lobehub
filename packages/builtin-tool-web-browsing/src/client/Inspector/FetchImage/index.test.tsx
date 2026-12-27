/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { highlightTextStyles, shinyTextStyles } from '@/styles';

import { WebBrowsingApiName } from '../../../types';
import FetchImageInspector from './index';

const renderInspector = (props: Record<string, unknown> = {}) =>
  render(
    <FetchImageInspector
      apiName={WebBrowsingApiName.fetchSingleImage}
      args={{}}
      identifier={'lobe-web-browsing'}
      {...(props as any)}
    />,
  );

describe('FetchImageInspector', () => {
  afterEach(() => cleanup());

  it('shows the single image label and url without the protocol', () => {
    const subject = `images.example.com/${'a'.repeat(500)}.png`;
    const url = `https://images.example.com/${'a'.repeat(500)}.png`;
    const { container } = renderInspector({ args: { url } });

    const summary = screen.getByText(subject);

    expect(container.textContent).toBe(
      `builtins.lobe-web-browsing.apiName.fetchSingleImage${subject}`,
    );
    expect(summary.className).not.toContain(highlightTextStyles.gold);
    expect(screen.queryByText(url)).toBeNull();
  });

  it('shows the multi image label and the image count', () => {
    const { container } = renderInspector({
      apiName: WebBrowsingApiName.fetchMultiImage,
      args: {
        urls: [
          'https://example.com/1.png',
          'https://example.com/2.png',
          'https://example.com/3.png',
        ],
      },
    });

    const count = screen.getByText('3 images');

    expect(container.textContent).toBe(
      'builtins.lobe-web-browsing.apiName.fetchMultiImage3 images',
    );
    expect(count.className).not.toContain(highlightTextStyles.gold);
  });

  it('shows the label without a summary while arguments stream in', () => {
    const { container } = renderInspector({ args: {}, isArgumentsStreaming: true });
    const title = screen.getByText('builtins.lobe-web-browsing.apiName.fetchSingleImage');

    expect(container.textContent).toBe('builtins.lobe-web-browsing.apiName.fetchSingleImage');
    expect(title.className).toContain(shinyTextStyles.shinyText);
  });

  it('ignores malformed url and urls arguments instead of throwing', () => {
    const malformedUrl = renderInspector({ args: { url: 123 } });
    expect(malformedUrl.container.textContent).toBe(
      'builtins.lobe-web-browsing.apiName.fetchSingleImage',
    );
    cleanup();

    const malformedUrls = renderInspector({
      apiName: WebBrowsingApiName.fetchMultiImage,
      args: { urls: 'not-an-array' },
    });
    expect(malformedUrls.container.textContent).toBe(
      'builtins.lobe-web-browsing.apiName.fetchMultiImage',
    );
    cleanup();

    const mixedUrls = renderInspector({
      apiName: WebBrowsingApiName.fetchMultiImage,
      args: { urls: ['https://example.com/1.png', 42, null] },
    });
    expect(mixedUrls.container.textContent).toBe(
      'builtins.lobe-web-browsing.apiName.fetchMultiImage1 images',
    );
  });
});
