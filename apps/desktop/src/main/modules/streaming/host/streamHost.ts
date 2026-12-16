// Entry of the stream host utility process: owns capture, encoding, input injection and the P2P
// sessions so none of that per-frame work runs on Electron's main thread. Started by
// StreamHostProcess; talks to it over process.parentPort and to the viewer window over a
// MessagePort it is handed.
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

import {
  openSimulatorInput,
  openSimulatorStream,
  type SimulatorInput,
  type SimulatorStream,
} from '@lobechat/electron-mac-stream';
import type { MessagePortMain } from 'electron';

import type { HostToViewerMessage, ViewerToHostMessage } from '~common/streaming/viewerPort';

import { AimdController } from '../congestion/aimd';
import { PublisherSession } from '../transport/publisherSession';
import { createLoopbackSignaling } from '../transport/signaling';
import { ViewerSession } from '../transport/viewerSession';
import { h264CodecString, toAnnexB } from './annexB';
import type { HostCommand } from './hostCommands';
import { applySimulatorInput } from './simulatorInputBridge';

const SIMULATOR_BITRATE = { initial: 8_000_000, max: 12_000_000, min: 1_000_000 };
const STATS_INTERVAL_MS = 500;

let viewerPort: MessagePortMain | undefined;
const resources: Array<{ close: () => void }> = [];
const encodeLatencies: number[] = [];
const counters = { captured: 0, keyframeRequests: 0, received: 0, sent: 0 };

const postToViewer = (message: HostToViewerMessage) => viewerPort?.postMessage(message);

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

/**
 * Publisher and viewer in this one process, joined by in-memory signaling but talking real
 * ICE/DTLS/RTP over localhost. The M0 harness for the whole pipeline on a single Mac.
 */
const startLoopback = (udid: string) => {
  stop();
  const developerDir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();
  const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
  const aimd = new AimdController(SIMULATOR_BITRATE);
  let stream: SimulatorStream | undefined;
  let input: SimulatorInput | undefined;

  const publisher = new PublisherSession({
    iceServers: [],
    onControl: () => {},
    onInput: (message) => input && applySimulatorInput(input, message),
    onKeyframeRequest: () => {
      counters.keyframeRequests++;
      stream?.requestKeyframe();
    },
    onStats: (report) => stream?.setBitrate(aimd.update(report, performance.now())),
    signaling: publisherSignaling,
  });
  resources.push(publisher);

  const viewer = new ViewerSession({
    iceServers: [],
    onAccessUnit: (unit) => {
      counters.received++;
      const sps =
        unit.codec === 'h264' ? unit.paramSets?.find((set) => (set[0] & 0x1f) === 7) : undefined;
      postToViewer({
        codec: unit.codec,
        codecString: sps ? h264CodecString(sps) : undefined,
        data: toAnnexB(unit.nalUnits),
        key: unit.key,
        receivedWallMs: Date.now(),
        type: 'access-unit',
      });
    },
    onControl: () => {},
    signaling: viewerSignaling,
  });
  resources.push(viewer);

  try {
    input = openSimulatorInput(
      { developerDir, udid },
      {
        onEvent: (event) => {
          if (event.type === 'hid-error') postToViewer({ message: event.message, type: 'error' });
        },
      },
    );
    resources.push(input);
    stream = openSimulatorStream(
      { bitrate: aimd.current, codec: 'h264', developerDir, lowLatency: true, udid },
      {
        onFrame: (frame) => {
          counters.captured++;
          encodeLatencies.push((frame.encodedUs - frame.captureUs) / 1000);
          if (publisher.sendVideo(frame)) counters.sent++;
        },
      },
    );
    resources.push(stream);
  } catch (error) {
    postToViewer({ message: (error as Error).message, type: 'error' });
    return;
  }

  const statsTimer = setInterval(() => {
    postToViewer({
      bitrate: aimd.current,
      counters: { ...counters, ...(stream?.stats() ?? { encoderDropped: 0, queueDropped: 0 }) },
      encodeP50Ms: median(encodeLatencies.splice(0)),
      rttMs: viewer.rttMs,
      type: 'stats',
    });
  }, STATS_INTERVAL_MS);
  resources.push({ close: () => clearInterval(statsTimer) });

  const onViewerMessage = (message: ViewerToHostMessage) => {
    if (message.type === 'input') viewer.sendInput(message.input);
    else if (message.type === 'keyframe') viewer.requestKeyframe();
    else if (message.type === 'probe-result') {
      const sorted = [...message.samples].sort((a, b) => a - b);
      console.info(
        `[streamHost] touch→picture samples=${sorted.length} p50=${median(sorted).toFixed(1)}ms p95=${(sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(1)}ms all=${sorted.map((value) => value.toFixed(0)).join(',')}`,
      );
    }
  };
  viewerPort?.on('message', (event) => onViewerMessage(event.data as ViewerToHostMessage));
};

process.parentPort.on('message', (event) => {
  const command = event.data as HostCommand;
  switch (command.type) {
    case 'attach-viewer': {
      viewerPort?.close();
      viewerPort = event.ports[0];
      viewerPort.start();
      break;
    }
    case 'start-loopback': {
      startLoopback(command.udid);
      break;
    }
    case 'stop': {
      stop();
      viewerPort?.close();
      process.exit(0);
    }
  }
});
