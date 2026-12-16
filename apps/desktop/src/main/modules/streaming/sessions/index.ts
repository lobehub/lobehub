import { existsSync } from 'node:fs';

import type { DeviceCapabilities, GatewayClient } from '@lobechat/device-gateway-client';

import { createLogger } from '@/utils/logger';

import { forkStreamHost } from '../host/hostProcess';
import { StreamingSessionManager } from './sessionManager';
import { openViewerWindow } from './viewerWindow';

const logger = createLogger('streaming:sessions');

/** Process-wide: one personal gateway connection, so one set of streaming sessions. */
export const streamingSessions = new StreamingSessionManager({
  createHost: forkStreamHost,
  onEnded: (sessionId, reason) => logger.info(`stream session ${sessionId} ended: ${reason}`),
});

/**
 * What this machine can publish. Every Desktop can view; publishing needs macOS, and Simulators
 * need CoreSimulator (installed with Xcode). The main display joins once its source ships.
 */
export const streamingCapabilities = (): DeviceCapabilities => {
  const mac = process.platform === 'darwin';
  return {
    streaming: {
      desktop: false,
      simulator: mac && existsSync('/Library/Developer/PrivateFrameworks/CoreSimulator.framework'),
    },
  };
};

/** Binds streaming to the personal gateway connection `client`. */
export const serveStreamingOf = (client: GatewayClient) => {
  client.setCapabilities(streamingCapabilities());
  streamingSessions.attachGateway({
    onStreamSignal: (listener) => client.on('stream_signal', listener),
    sendStreamSignal: (signal) => client.sendStreamSignal(signal),
  });
  // `disconnected` is final (sign-out, manual disconnect); a network drop reports `reconnecting`
  // and leaves the peer-to-peer sessions running.
  client.on('status_changed', (status) => {
    if (status === 'disconnected') streamingSessions.stopAll('signed_out');
  });
};

/** Opens a viewer window streaming `deviceId`; `udid` picks its Simulator when listed. */
export const openStreamViewer = async (options: {
  buildRendererUrl: (path: string) => Promise<string>;
  deviceId: string;
  deviceName?: string;
  udid?: string;
}) => {
  // The host is started once the gateway returns ICE servers, after it holds the window's port.
  const { host, sessionId } = streamingSessions.openViewer(options.deviceId);
  await openViewerWindow({
    buildRendererUrl: options.buildRendererUrl,
    host,
    onClosed: () => streamingSessions.close(sessionId, 'viewer_closed'),
    title: options.deviceName ?? options.deviceId,
    udid: options.udid,
  });
  return { sessionId };
};
