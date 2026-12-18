import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ViewerSnapshot } from './client/ViewerClient';
import StageOverlay from './StageOverlay';

const ended = {
  connection: 'ended',
  endReason: 'peer_closed',
  hasPicture: false,
} as ViewerSnapshot;

describe('StageOverlay', () => {
  it('leaves closing an ended session to its host, which may be a Portal in the app window', () => {
    const onClose = vi.fn();
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(
      <StageOverlay closeLabel={'Close'} deviceName={'Mac'} snapshot={ended} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    close.mockRestore();
  });
});
