import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ProviderCombine, ProviderIcon } from './providerIcon';

describe('provider artwork', () => {
  it.each([
    { provider: 'unsloth', title: 'Unsloth' },
    { provider: 'Unsloth', title: 'Unsloth' },
    { provider: 'typesafe', title: 'TypeSafe AI' },
    { provider: 'TypeSafe', title: 'TypeSafe AI' },
  ])('renders the official $provider avatar and wordmark', ({ provider, title }) => {
    const avatar = renderToStaticMarkup(createElement(ProviderIcon, { provider, type: 'avatar' }));
    const wordmark = renderToStaticMarkup(createElement(ProviderCombine, { provider }));

    expect(avatar).toContain(`<title>${title}</title>`);
    expect(avatar).not.toContain('lucide-provider');
    expect(wordmark).toContain(`<title>${title}</title>`);
    expect(wordmark).not.toContain('lucide-provider');
    expect((wordmark.match(/<svg /g) || []).length).toBe(2);
  });

  it.each(['elevenlabs', 'ElevenLabs'])(
    'renders the official %s avatar and wordmark',
    (provider) => {
      const avatar = renderToStaticMarkup(
        createElement(ProviderIcon, { provider, type: 'avatar' }),
      );
      const wordmark = renderToStaticMarkup(createElement(ProviderCombine, { provider }));

      expect(avatar).toContain('<title>ElevenLabs</title>');
      expect(avatar).not.toContain('lucide-provider');
      // The brand's combined artwork is the wordmark alone.
      expect(wordmark).toContain('<title>ElevenLabs</title>');
      expect(wordmark).not.toContain('lucide-provider');
    },
  );

  it.each([
    ['fishaudio', 'FishAudio'],
    ['doubaospeech', 'Doubao'],
  ])('renders the %s avatar from the %s artwork', (provider, title) => {
    const avatar = renderToStaticMarkup(createElement(ProviderIcon, { provider, type: 'avatar' }));
    const wordmark = renderToStaticMarkup(createElement(ProviderCombine, { provider }));

    expect(avatar).toContain(`<title>${title}</title>`);
    expect(avatar).not.toContain('lucide-provider');
    expect(wordmark).not.toContain('lucide-provider');
  });

  it('tells ChatGPT apart from OpenAI by the Codex mark and keeps its name', () => {
    const avatar = (provider: string) =>
      renderToStaticMarkup(createElement(ProviderIcon, { provider, type: 'avatar' }));
    const wordmark = renderToStaticMarkup(createElement(ProviderCombine, { provider: 'chatgpt' }));

    expect(avatar('chatgpt')).toContain('<title>Codex</title>');
    expect(avatar('openai')).toContain('<title>OpenAI</title>');
    expect(wordmark).toContain('aria-label="ChatGPT"');
    expect(wordmark).toContain('ChatGPT</span>');
    // The logo only: Codex's own wordmark is not drawn.
    expect(wordmark.match(/<svg /g)).toHaveLength(1);
  });

  it.each(['orvado', 'Orvado'])(
    'renders the official %s avatar and combined wordmark',
    (provider) => {
      const avatar = renderToStaticMarkup(
        createElement(ProviderIcon, { provider, type: 'avatar' }),
      );
      const wordmark = renderToStaticMarkup(createElement(ProviderCombine, { provider }));

      expect(avatar).toContain('<title>Orvado</title>');
      expect(avatar).not.toContain('lucide-provider');
      expect(wordmark).toContain('aria-label="Orvado"');
      expect(wordmark).toContain('Orvado</span>');
      expect(wordmark).not.toContain('lucide-provider');
    },
  );
});
