import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { FOCUS_HOME_COMPOSER_STATE, useFocusHomeComposer } from './composerFocus';

const focus = vi.fn();

const Composer = () => {
  const ref = useRef({ focus });
  useFocusHomeComposer(ref);
  return null;
};

describe('useFocusHomeComposer', () => {
  it('focuses on every navigation that asks for it, and on no other', async () => {
    const router = createMemoryRouter([{ element: <Composer />, path: '*' }], {
      initialEntries: ['/'],
    });
    render(<RouterProvider router={router} />);
    expect(focus).not.toHaveBeenCalled();

    await act(() => router.navigate('/topic/tpc_1'));
    expect(focus).not.toHaveBeenCalled();

    await act(() => router.navigate('/', { state: FOCUS_HOME_COMPOSER_STATE }));
    expect(focus).toHaveBeenCalledTimes(1);

    // Asked again while already on Home.
    await act(() => router.navigate('/', { replace: true, state: FOCUS_HOME_COMPOSER_STATE }));
    expect(focus).toHaveBeenCalledTimes(2);
  });
});
