import { describe, expect, it, vi } from 'vitest';

import { dispatchResourceStreamMessage } from './resourceStream';

const handlers = () => ({ onEnd: vi.fn(), onEvent: vi.fn(), onReady: vi.fn() });

describe('dispatchResourceStreamMessage', () => {
  it('reports ready with its reliability, defaulting to unreliable', () => {
    const h = handlers();
    dispatchResourceStreamMessage({ data: '{"reliable":true}', event: 'ready', id: '' }, h);
    dispatchResourceStreamMessage({ data: '{}', event: 'ready', id: '' }, h);
    expect(h.onReady.mock.calls).toEqual([[{ reliable: true }], [{ reliable: false }]]);
  });

  it('forwards resource events with their actor and data', () => {
    const h = handlers();
    dispatchResourceStreamMessage(
      {
        data: JSON.stringify({
          actorId: 'u2',
          data: { holderId: 'u2' },
          timestamp: 1,
          type: 'lock.changed',
        }),
        event: 'lock.changed',
        id: '',
      },
      h,
    );
    expect(h.onEvent).toHaveBeenCalledWith('lock.changed', {
      actorId: 'u2',
      data: { holderId: 'u2' },
    });
  });

  it('ignores heartbeats, connection notices and unparsable data', () => {
    const h = handlers();
    dispatchResourceStreamMessage({ data: '{}', event: 'heartbeat', id: '' }, h);
    dispatchResourceStreamMessage({ data: '{}', event: 'connected', id: '' }, h);
    dispatchResourceStreamMessage({ data: 'not json', event: 'doc.updated', id: '' }, h);
    expect(h.onEvent).not.toHaveBeenCalled();
    expect(h.onReady).not.toHaveBeenCalled();
  });
});
