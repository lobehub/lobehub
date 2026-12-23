import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import CheckError from './CheckError';

vi.mock('@/features/OllamaSetupGuide', () => ({
  default: ({ corsOnly }: { corsOnly?: boolean }) => (
    <div>{corsOnly ? 'cors-guide' : 'setup-guide'}</div>
  ),
}));

vi.mock('@/features/OllamaModelDownloader', () => ({
  default: ({ model }: { model: string }) => <div>{`download:${model}`}</div>,
}));

const renderError = (error: any) =>
  render(<CheckError defaultError={<div>default-error</div>} error={error} setError={vi.fn()} />);

describe('Ollama CheckError', () => {
  it('offers the model downloader for a single-quoted missing-model error', async () => {
    renderError({
      body: { error: { message: "model 'smollm2:135m' not found" } },
      message: 'error',
      type: 'OllamaBizError',
    });

    expect(await screen.findByText('download:smollm2:135m')).toBeInTheDocument();
  });

  it('still offers the model downloader for the double-quoted form', async () => {
    renderError({
      body: { error: { message: 'model "llama3.2:3b" not found' } },
      message: 'error',
      type: 'OllamaBizError',
    });

    expect(await screen.findByText('download:llama3.2:3b')).toBeInTheDocument();
  });

  it('shows the install guide only when Ollama is really unavailable', async () => {
    renderError({
      message: 'Ollama service is unavailable',
      type: 'OllamaServiceUnavailable',
    });

    expect(await screen.findByText('setup-guide')).toBeInTheDocument();
  });

  it('shows the CORS guide when Ollama is running but the browser request is blocked', async () => {
    renderError({
      message: 'Ollama is running but the browser could not read its response.',
      type: 'OllamaCorsError',
    });

    expect(await screen.findByText('cors-guide')).toBeInTheDocument();
    expect(screen.queryByText('setup-guide')).not.toBeInTheDocument();
  });

  it('falls back to the default error for other failures', async () => {
    renderError({
      body: { error: { message: 'internal server error' } },
      message: 'error',
      type: 'OllamaBizError',
    });

    expect(await screen.findByText('default-error')).toBeInTheDocument();
    expect(screen.queryByText('cors-guide')).not.toBeInTheDocument();
    expect(screen.queryByText('setup-guide')).not.toBeInTheDocument();
  });
});
