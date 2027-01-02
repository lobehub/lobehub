import { describe, expect, it } from 'vitest';

import { gatewayRunOperationMetadata } from './runOperationMetadata';

describe('gatewayRunOperationMetadata', () => {
  it('keeps the server run id, producer type, and static steer capability on the local op', () => {
    expect(gatewayRunOperationMetadata({ heteroType: 'claude-code', operationId: 'op-1' })).toEqual(
      { heteroType: 'claude-code', liveSteer: true, serverOperationId: 'op-1' },
    );
    expect(gatewayRunOperationMetadata({ heteroType: 'opencode', operationId: 'op-2' })).toEqual({
      heteroType: 'opencode',
      serverOperationId: 'op-2',
      steerUnsupported: true,
    });
  });

  it('reuses a remembered or dispatched liveSteer for runtime-dependent agents like Codex', () => {
    expect(gatewayRunOperationMetadata({ heteroType: 'codex', operationId: 'op-1' })).toEqual({
      heteroType: 'codex',
      serverOperationId: 'op-1',
    });
    expect(
      gatewayRunOperationMetadata({
        heteroType: 'codex',
        operationId: 'op-2',
        rememberedLiveSteer: true,
      }),
    ).toEqual({ heteroType: 'codex', liveSteer: true, serverOperationId: 'op-2' });
    expect(
      gatewayRunOperationMetadata({
        heteroType: 'codex',
        liveSteer: false,
        operationId: 'op-3',
        rememberedLiveSteer: true,
      }),
    ).toEqual({ heteroType: 'codex', serverOperationId: 'op-3', steerUnsupported: true });
  });

  it('preserves an explicit native-runtime marker', () => {
    expect(gatewayRunOperationMetadata({ heteroType: null, operationId: 'op-1' })).toEqual({
      heteroType: null,
      serverOperationId: 'op-1',
    });
  });
});
