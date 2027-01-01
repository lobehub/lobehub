// Entry of the stream host utility process: owns capture, encoding, input injection and the P2P
// sessions so none of that per-frame work runs on Electron's main thread. Started by the main
// process; talks to it over process.parentPort (commands, signaling) and to a viewer window over a
// MessagePort it is handed.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import type { StreamRelayQuota } from '@lobechat/device-gateway-client';
import type {
  HostToViewerMessage,
  ViewerToHostMessage,
} from '@lobechat/electron-client-ipc/streaming';
import type { MessagePortMain } from 'electron';
import nodeDataChannel from 'node-datachannel';

import type { IceServerInput } from '../transport/iceServers';
import { createLocalNetworkWatch } from '../transport/localNetwork';
import { relayOnlySignaling } from '../transport/relayOnly';
import {
  createLoopbackSignaling,
  type SignalingChannel,
  type SignalMessage,
} from '../transport/signaling';
import { prepareTurn } from '../transport/turnTunnel';
import type { HostCommand, HostEvent } from './hostCommands';
import {
  type ConsentAnswer,
  type ConsentRequest,
  PublisherController,
} from './publisherController';
import { STREAM_TOOLS_DIR_ENV } from './shellModules';
import { raiseHostTimerResolution } from './timerResolution';
import { ViewerBridge } from './viewerBridge';

const STATS_INTERVAL_MS = 500;

let viewerPort: MessagePortMain | undefined;
const resources: Array<{ close: () => void }> = [];
const signalListeners = new Set<(message: SignalMessage) => void>();

const emit = (event: HostEvent) => process.parentPort.postMessage(event);

const localNetwork = createLocalNetworkWatch(() => {
  console.warn('[streamHost] ICE candidate unreachable (EHOSTUNREACH)');
  emit({ type: 'local-network-blocked' });
});
nodeDataChannel.initLogger('Warning', localNetwork.onLog);
if (raiseHostTimerResolution()) console.info('[streamHost] system timer raised to 1 ms');

const logRelay = (message: string) => console.info(`[streamHost] relay only: ${message}`);

/** Logs each distinct thing libjuice says about TURN; at `Warning` a silent relay logs nothing. */
const traceRelay = () => {
  const logged = new Set<string>();
  nodeDataChannel.initLogger('Info', (level, message) => {
    localNetwork.onLog(level, message);
    const line = message.replace(/^rtc::\S+: (?:juice: )?/, '');
    if (!/TURN|STUN/.test(line) || logged.has(line)) return;
    logged.add(line);
    logRelay(line);
  });
};

/** Signaling through the main process, which relays it over Device Gateway. */
const parentSignaling: SignalingChannel = {
  onMessage: (listener) => {
    signalListeners.add(listener);
    return () => signalListeners.delete(listener);
  },
  send: (message) => emit({ message, type: 'signal' }),
};

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const stop = () => {
  for (const resource of resources.splice(0).reverse()) {
    try {
      resource.close();
    } catch (error) {
      console.error('[streamHost] close failed', error);
    }
  }
};

let resolvedDeveloperDir: string | undefined;
/** Xcode's location, looked up when a Simulator is first opened: a Mac without it still streams its
 * desktop. */
const developerDir = () =>
  (resolvedDeveloperDir ??= execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim());

const pendingConsent = new Map<
  number,
  { onCode: () => void; resolve: (answer: ConsentAnswer) => void }
>();
let consentRequests = 0;
/** The viewing end of this host, told its credential once the publisher proved who it is. */
let viewerBridge: ViewerBridge | undefined;

/** Desktop consent is the main process's to give: it shows the dialog and keeps the viewers. */
const requestConsentFromMain = (
  viewerName: string,
  credential: string | undefined,
  request: ConsentRequest,
) => {
  const requestId = ++consentRequests;
  const { promise, resolve } = Promise.withResolvers<ConsentAnswer>();
  pendingConsent.set(requestId, { onCode: request.onCode, resolve });
  emit({
    ...(request.confirmCode && { confirmCode: true }),
    ...(request.scope && { scope: request.scope }),
    credential,
    requestId,
    type: 'consent-request',
    viewerName,
  });
  return promise;
};

const startPublisher = (
  signaling: SignalingChannel,
  iceServers: IceServerInput[],
  requestConsent: (
    viewerName: string,
    credential: string | undefined,
    request: ConsentRequest,
  ) => Promise<ConsentAnswer>,
  relayQuota?: StreamRelayQuota,
) => {
  const controller = new PublisherController({
    // The scrcpy server is staged next to this bundle at build time.
    bundledDir: __dirname,
    cacheDir:
      process.env[STREAM_TOOLS_DIR_ENV] ?? path.join(os.tmpdir(), 'lobehub-streaming-tools'),
    developerDir,
    iceServers,
    onPeerState: (state) => emit({ state, type: 'peer-state' }),
    onPermissionNeeded: (permission) => emit({ permission, type: 'permission-needed' }),
    relayQuota,
    onPublishing: (viewerName, source) => emit({ source, type: 'publishing', viewerName }),
    requestConsent,
    signaling,
  });
  resources.push(controller);
  return controller;
};

const startViewer = (
  signaling: SignalingChannel,
  iceServers: IceServerInput[],
  publisher?: PublisherController,
  hello: { confirmCode?: boolean; unattendedCredential?: string } = {},
  onPeerState?: (state: string) => void,
) => {
  if (!viewerPort) throw new Error('viewer role needs the viewer window port first');
  const port = viewerPort;
  const bridge = new ViewerBridge(port, {
    iceServers,
    onPeerState: (state) => {
      onPeerState?.(state);
      emit({ state, type: 'peer-state' });
      port.postMessage({ state, type: 'connection' } satisfies HostToViewerMessage);
    },
    confirmCode: hello.confirmCode,
    onConsentGranted: () => emit({ type: 'consent-granted' }),
    onUnattendedCredential: (credential) => emit({ credential, type: 'unattended-credential' }),
    signaling,
    unattendedCredential: hello.unattendedCredential,
  });
  viewerBridge = bridge;
  resources.push(bridge);

  viewerPort.on('message', (event) => {
    const message = event.data as ViewerToHostMessage;
    if (message.type !== 'probe-result') return;
    const sorted = [...message.samples].sort((a, b) => a - b);
    console.info(
      `[streamHost] touch→picture samples=${sorted.length} p50=${median(sorted).toFixed(1)}ms p95=${(sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(1)}ms all=${sorted.map((value) => value.toFixed(0)).join(',')}`,
    );
  });

  viewerPort.start();

  const timer = setInterval(() => {
    const stats: Extract<HostToViewerMessage, { type: 'stats' }> = {
      received: bridge.receivedUnits,
      rttMs: bridge.session.rttMs,
      type: 'stats',
      ...(publisher && {
        publisher: {
          ...publisher.counters,
          ...publisher.encoderStats,
          bitrate: publisher.bitrate,
          encodeP50Ms: median(publisher.encodeLatencies.splice(0)),
        },
      }),
    };
    bridge.post(stats);
  }, STATS_INTERVAL_MS);
  resources.push({ close: () => clearInterval(timer) });
  return bridge;
};

// Binding the loopback socket is asynchronous. Preserve IPC order so the first offer
// and trickled candidates cannot arrive before the peer has subscribed.
let commands = Promise.resolve();
process.parentPort.on('message', (event) => {
  commands = commands.then(() => handleCommand(event));
});

async function handleCommand(event: Electron.MessageEvent) {
  const command = event.data as HostCommand;
  try {
    switch (command.type) {
      case 'attach-viewer': {
        // Not started here: the port queues the window's hello until the viewer role listens.
        viewerPort?.close();
        viewerPort = event.ports[0];
        break;
      }
      case 'start-loopback': {
        stop();
        const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
        // The viewer window picks the source, exactly as in a real session. The viewer is the
        // developer at this very Mac, so the desktop needs no consent here.
        startViewer(
          viewerSignaling,
          [],
          startPublisher(publisherSignaling, [], async () => ({ granted: true })),
        );
        break;
      }
      case 'start': {
        stop();
        localNetwork.reset();
        const tunnel = await prepareTurn(command.iceServers);
        resources.push(tunnel);
        if (command.role === 'publisher') {
          startPublisher(
            parentSignaling,
            tunnel.servers,
            requestConsentFromMain,
            command.relayQuota,
          );
        } else {
          if (command.relayOnly) traceRelay();
          const signaling = command.relayOnly
            ? relayOnlySignaling(parentSignaling, () =>
                logRelay('the streamed Mac offered its relay'),
              )
            : parentSignaling;
          const bridge = startViewer(
            signaling,
            tunnel.servers,
            undefined,
            {
              confirmCode: command.confirmCode,
              unattendedCredential: command.unattendedCredential,
            },
            (state) => {
              if (state !== 'connected') return;
              const message = `connected over ${bridge.session.link}`;
              if (command.relayOnly) logRelay(message);
              else console.info('[streamHost]', message);
            },
          );
        }
        break;
      }
      case 'consent-result': {
        pendingConsent.get(command.requestId)?.resolve({
          credential: command.credential,
          granted: command.granted,
        });
        pendingConsent.delete(command.requestId);
        break;
      }
      case 'consent-progress': {
        pendingConsent.get(command.requestId)?.onCode();
        break;
      }
      case 'identity': {
        if (command.unattendedCredential)
          viewerBridge?.setUnattendedCredential(command.unattendedCredential);
        viewerPort?.postMessage({
          identity: command.identity,
          type: 'identity',
        } satisfies HostToViewerMessage);
        break;
      }
      case 'signal': {
        for (const listener of signalListeners) listener(command.message);
        break;
      }
      case 'waiting': {
        viewerPort?.postMessage({
          reason: command.reason,
          type: 'waiting',
        } satisfies HostToViewerMessage);
        break;
      }
      case 'stop': {
        stop();
        if (command.reason) {
          viewerPort?.postMessage({
            reason: command.reason,
            type: 'ended',
          } satisfies HostToViewerMessage);
        }
        viewerPort?.close();
        process.exit(0);
      }
    }
  } catch (error) {
    viewerPort?.postMessage({
      message: (error as Error).message,
      type: 'error',
    } satisfies HostToViewerMessage);
    console.error('[streamHost]', error);
  }
}
