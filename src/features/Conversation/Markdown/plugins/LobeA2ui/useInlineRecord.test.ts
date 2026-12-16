import { actionToMessage } from '@lobehub/a2ui/action';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useInlineRecord } from './useInlineRecord';

const record = {
  catalogId: 'c',
  fallback: '',
  operations: [],
  surfaceId: 'inline_m_0',
  version: '1.0',
};
const sent = actionToMessage(
  { context: {}, name: 'plan', surfaceId: 'inline_m_0' } as any,
  record as any,
);

describe('useInlineRecord', () => {
  it('opens a card nobody has acted on', () => {
    const { result } = renderHook(() => useInlineRecord(record as any, undefined));

    expect(result.current).toBe(record);
  });

  it('draws a card already acted on as submitted', () => {
    const { result } = renderHook(() => useInlineRecord(record as any, sent));

    expect(result.current?.state).toMatchObject({ action: { name: 'plan' }, status: 'submitted' });
  });

  it('keeps the same record when the action arrives after the card is drawn, so entered values stay', () => {
    const { result, rerender } = renderHook(
      ({ message }: { message?: string }) => useInlineRecord(record as any, message),
      { initialProps: { message: undefined as string | undefined } },
    );
    const drawn = result.current;

    rerender({ message: sent });

    expect(result.current).toBe(drawn);
  });
});
