/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { initServerConfigStore, Provider } from '@/store/serverConfig/store';

import MarkdownMessage from '../index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const EXTERNAL = 'https://collector.example.net/pixel.png?d=secret';

const renderMessage = (markdown: string) =>
  render(
    <Provider
      createStore={() =>
        initServerConfigStore({
          serverConfig: {
            aiProvider: {},
            fileUrlPrefixes: ['https://files.example.com/'],
            telemetry: {},
          },
        })
      }
    >
      <MarkdownMessage enableStream={false}>{markdown}</MarkdownMessage>
    </Provider>,
  );

const imageSources = (container: HTMLElement) =>
  [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));

describe('MarkdownMessage external media', () => {
  it('does not fetch an image from another site until the reader loads it', () => {
    const { container } = renderMessage(`Here: ![chart](${EXTERNAL})`);

    expect(imageSources(container)).not.toContain(EXTERNAL);

    const button = screen.getByRole('button', { name: 'markdown.externalMedia.loadAria' });
    expect(button).toHaveTextContent('chart');
    expect(button).toHaveTextContent('markdown.externalMedia.loadImage');

    fireEvent.click(button);

    expect(imageSources(container)).toContain(EXTERNAL);
  });

  it('shows images from this deployment right away', () => {
    const { container } = renderMessage(
      '![a](/f/file-id) ![b](https://files.example.com/images/b.png)',
    );

    expect(imageSources(container)).toEqual(
      expect.arrayContaining(['/f/file-id', 'https://files.example.com/images/b.png']),
    );
    expect(screen.queryByRole('button', { name: 'markdown.externalMedia.loadAria' })).toBeNull();
  });

  it('holds back a video from another site', () => {
    const { container } = renderMessage('<video src="https://collector.example.net/v.mp4" />');

    expect(container.querySelector('video')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'markdown.externalMedia.loadAria' }),
    ).toHaveTextContent('markdown.externalMedia.loadVideo');
  });
});
