import type * as LobeUI from '@lobehub/ui';
import { ModalFooter } from '@lobehub/ui';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

const createModal = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof LobeUI>()),
  createModal,
}));

const { openCompressionSummary } = await import('./SummaryModal');

describe('openCompressionSummary', () => {
  it('wraps the footer in ModalFooter so the button gets the modal padding', () => {
    openCompressionSummary({ content: 'summary', onCancelCompression: vi.fn() });

    const { footer } = (createModal.mock.calls[0] as any[])[0];
    expect(isValidElement(footer)).toBe(true);
    expect(footer.type).toBe(ModalFooter);
  });
});
