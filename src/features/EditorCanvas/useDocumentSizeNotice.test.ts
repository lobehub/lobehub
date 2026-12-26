import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDocumentStore } from '@/store/document';
import { createInitialEditorContentState } from '@/store/document/slices/editor/initialState';

import { useDocumentSizeNotice } from './useDocumentSizeNotice';

const action = { type: 'upgrade' };
vi.mock('@/business/client/hooks/useBusinessDocumentSizeLimit', () => ({
  useBusinessDocumentSizeLimit: () => ({ action, plan: 'plus' }),
}));

const LIMIT = 512 * 1024;

const seed = (overrides: Parameters<typeof createInitialEditorContentState>[1]) =>
  act(() => {
    useDocumentStore.setState({
      documents: { 'doc-1': createInitialEditorContentState('page', overrides) },
    });
  });

describe('useDocumentSizeNotice', () => {
  beforeEach(() => {
    act(() => useDocumentStore.setState({ documents: {} }));
  });

  it('is empty before the server reported a size', () => {
    seed({});
    expect(renderHook(() => useDocumentSizeNotice('doc-1')).result.current).toBeUndefined();
  });

  it('shows the size, the limit and the plan the save reported, with the upgrade action', () => {
    seed({ size: { bodyBytes: 0.8 * LIMIT, limit: LIMIT, plan: 'free', state: 'warn' } });
    const { result } = renderHook(() => useDocumentSizeNotice('doc-1'));

    expect(result.current).toMatchObject({
      action,
      notice: { kind: 'warn', refused: false },
      values: { limit: '512 KB', percent: 80, size: '410 KB' },
    });
    // The key-passthrough i18n mock returns the plan id as the default value.
    expect(result.current?.planLabel).toBe('free');
  });

  it('falls back to the plan the deployment knows', () => {
    seed({ size: { bodyBytes: 0.9 * LIMIT, limit: LIMIT, state: 'warn' } });
    expect(renderHook(() => useDocumentSizeNotice('doc-1')).result.current?.planLabel).toBe('plus');
  });

  it('follows a refused save over the last stored size', () => {
    seed({
      size: { bodyBytes: 0.5 * LIMIT, limit: LIMIT, state: 'ok' },
      sizeLimitError: { bodyBytes: 580 * 1024, limit: LIMIT },
    });
    const { result } = renderHook(() => useDocumentSizeNotice('doc-1'));

    expect(result.current?.notice).toMatchObject({ kind: 'blocked', refused: true });
    expect(result.current?.values.size).toBe('580 KB');
  });
});
