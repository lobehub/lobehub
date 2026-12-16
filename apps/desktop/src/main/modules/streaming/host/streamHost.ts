// Entry of the stream host utility process: owns capture, encoding, input injection and the P2P
// sessions so none of that per-frame work runs on Electron's main thread. Started by the main
// process; talks to it over process.parentPort (commands, signaling) and to a viewer window over a
// MessagePort it is handed.
import { execFileSync } from 'node:child_process';

import type { MessagePortMain } from 'electron';

import type { HostToViewerMessage, ViewerToHostMessage } from '~common/streaming/viewerPort';

import type { IceServerInput } from '../transport/iceServers';
import {
  createLoopbackSignaling,
  type SignalingChannel,
  type SignalMessage,
} from '../transport/signaling';
import type { HostCommand, HostEvent } from './hostCommands';
import { PublisherController } from './publisherController';
import { ViewerBridge } from './viewerBridge';

const STATS_INTERVAL_MS = 500;

let viewerPort: MessagePortMain | undefined;
const resources: Array<{ close: () => void }> = [];
const signalListeners = new Set<(message: SignalMessage) => void>();

const emit = (event: HostEvent) => process.parentPort.postMessage(event);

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

const developerDir = () => execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();

const startPublisher = (signaling: SignalingChannel, iceServers: IceServerInput[]) => {
  const controller = new PublisherController({
    developerDir: developerDir(),
    iceServers,
    onPeerState: (state) => emit({ state, type: 'peer-state' }),
    signaling,
  });
  resources.push(controller);
  return controller;
};

const startViewer = (
  signaling: SignalingChannel,
  iceServers: IceServerInput[],
  publisher?: PublisherController,
) => {
  if (!viewerPort) throw new Error('viewer role needs the viewer window port first');
  const bridge = new ViewerBridge(viewerPort, {
    iceServers,
    onPeerState: (state) => emit({ state, type: 'peer-state' }),
    signaling,
  });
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
};

process.parentPort.on('message', (event) => {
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
        // The viewer window picks the Simulator, exactly as in a real session.
        startViewer(viewerSignaling, [], startPublisher(publisherSignaling, []));
        break;
      }
      case 'start': {
        stop();
        if (command.role === 'publisher') startPublisher(parentSignaling, command.iceServers);
        else startViewer(parentSignaling, command.iceServers);
        break;
      }
      case 'signal': {
        for (const listener of signalListeners) listener(command.message);
        break;
      }
      case 'stop': {
        stop();
        if (command.reason) {
          viewerPort?.postMessage({
            message: `Session ended: ${command.reason}`,
            type: 'error',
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
});
