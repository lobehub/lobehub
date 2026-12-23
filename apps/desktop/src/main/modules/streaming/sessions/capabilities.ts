import { existsSync } from 'node:fs';

import type { DeviceCapabilities } from '@lobechat/device-gateway-client';

/**
 * What this machine can publish. Every Desktop can view; publishing needs macOS, and Simulators
 * need CoreSimulator (installed with Xcode). Kept free of Electron so the stream host daemon
 * declares the same.
 */
export const streamingCapabilities = (): DeviceCapabilities => {
  const mac = process.platform === 'darwin';
  return {
    streaming: {
      desktop: mac,
      simulator: mac && existsSync('/Library/Developer/PrivateFrameworks/CoreSimulator.framework'),
    },
  };
};
