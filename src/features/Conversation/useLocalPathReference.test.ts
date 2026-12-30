import { describe, expect, it } from 'vitest';

import { canExecutionTargetReadLocalPaths } from '@/helpers/executionTarget';

import {
  canReadLocalFileReferences,
  canRuntimeReachLocalMachine,
  hasLocalPathReferenceScope,
} from './useLocalPathReference';

const base = {
  isHeterogeneous: false,
  isLocalSystemEnabled: true,
  pinnedPluginIds: [] as string[],
  toolMode: 'agent' as const,
};

describe('canReadLocalFileReferences', () => {
  it('allows local references in agent mode with local system enabled', () => {
    expect(canReadLocalFileReferences(base)).toBe(true);
  });

  it('keeps uploading in chat mode, which never offers lobe-local-system', () => {
    expect(canReadLocalFileReferences({ ...base, toolMode: 'chat' })).toBe(false);
  });

  it('allows custom mode only when lobe-local-system is pinned', () => {
    expect(canReadLocalFileReferences({ ...base, toolMode: 'custom' })).toBe(false);
    expect(
      canReadLocalFileReferences({
        ...base,
        pinnedPluginIds: ['lobe-local-system'],
        toolMode: 'custom',
      }),
    ).toBe(true);
  });

  it('requires local system for builtin agents but not for heterogeneous agents', () => {
    expect(canReadLocalFileReferences({ ...base, isLocalSystemEnabled: false })).toBe(false);
    expect(
      canReadLocalFileReferences({
        ...base,
        isHeterogeneous: true,
        isLocalSystemEnabled: false,
        toolMode: 'chat',
      }),
    ).toBe(true);
  });
});

describe('canRuntimeReachLocalMachine', () => {
  it('uploads instead of referencing a path when a server-run agent has no device gateway', () => {
    expect(canRuntimeReachLocalMachine({ gatewayConnected: false, runtime: 'gateway' })).toBe(
      false,
    );
    expect(canRuntimeReachLocalMachine({ gatewayConnected: true, runtime: 'gateway' })).toBe(true);
  });

  it('allows local path references when this machine is online via its bound workspace/CLI device', () => {
    expect(
      canRuntimeReachLocalMachine({
        boundDeviceOnline: true,
        gatewayConnected: false,
        runtime: 'gateway',
      }),
    ).toBe(true);
  });

  it('lets in-process runs read the path whether or not the gateway is connected', () => {
    expect(canRuntimeReachLocalMachine({ gatewayConnected: false, runtime: 'hetero' })).toBe(true);
    expect(canRuntimeReachLocalMachine({ gatewayConnected: false, runtime: 'client' })).toBe(true);
  });

  it('uploads when the runtime cannot be resolved', () => {
    expect(canRuntimeReachLocalMachine({ gatewayConnected: true, runtime: undefined })).toBe(false);
  });
});

describe('hasLocalPathReferenceScope', () => {
  it('allows heterogeneous agents to reference dropped local paths even before picking a working directory', () => {
    expect(hasLocalPathReferenceScope({ isHeterogeneous: true, workingDirectory: undefined })).toBe(
      true,
    );
    expect(
      hasLocalPathReferenceScope({ isHeterogeneous: false, workingDirectory: undefined }),
    ).toBe(false);
    expect(
      hasLocalPathReferenceScope({ isHeterogeneous: false, workingDirectory: '/Users/dev/app' }),
    ).toBe(true);
  });
});

describe('canExecutionTargetReadLocalPaths (multi-id workspace machine)', () => {
  it('matches this machine when boundDeviceId is its workspace device id', () => {
    const localIds = ['personal-device-1', 'workspace-device-1'];
    expect(
      canExecutionTargetReadLocalPaths(
        'device',
        { boundDeviceId: 'workspace-device-1', executionTarget: 'device' },
        localIds,
      ),
    ).toBe(true);
    expect(
      canExecutionTargetReadLocalPaths(
        'device',
        { boundDeviceId: 'personal-device-1', executionTarget: 'device' },
        localIds,
      ),
    ).toBe(true);
    expect(
      canExecutionTargetReadLocalPaths(
        'device',
        { boundDeviceId: 'remote-device-2', executionTarget: 'device' },
        localIds,
      ),
    ).toBe(false);
    expect(
      canExecutionTargetReadLocalPaths(
        'device',
        { boundDeviceId: 'workspace-device-1', executionTarget: 'device' },
        [],
      ),
    ).toBe(false);
  });
});
