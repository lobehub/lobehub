import nodeDataChannel, { type DataChannelInitConfig, type PeerConnection } from 'node-datachannel';

import type { IceServerInput } from './iceServers';
import { toRtcIceServers } from './iceServers';
import { classifyLink } from './link';
import type { SignalingChannel } from './signaling';

export const VIDEO_MID = 'video';
export const AUDIO_MID = 'audio';
export const PAYLOAD_TYPES = { h264: 96, h265: 98, opus: 111 } as const;
export const VIDEO_SSRCS = { h264: 0x4c_4f_42_01, h265: 0x4c_4f_42_02 } as const;
export const AUDIO_SSRC = 0x4c_4f_42_03;
export const VIEWER_SSRC = 0x4c_4f_42_10;
export const RTP_MAX_FRAGMENT = 1200;

/** DataChannels the publisher opens; the viewer finds them by label. */
export const CHANNELS = {
  clipboard: { label: 'clipboard', init: {} },
  control: { label: 'control', init: {} },
  files: { label: 'files', init: {} },
  input: { label: 'input', init: {} },
  // A late pointer move is worthless; an `up` that never arrives strands a finger, so only moves
  // ride this channel.
  pointer: { label: 'pointer', init: { maxRetransmits: 0, unordered: true } },
  stats: { label: 'stats', init: { maxRetransmits: 0, unordered: true } },
} satisfies Record<string, { init: DataChannelInitConfig; label: string }>;

export type ChannelName = keyof typeof CHANNELS;

/** A PeerConnection wired to a signaling channel in both directions. */
export const createPeer = (
  name: string,
  iceServers: IceServerInput[],
  signaling: SignalingChannel,
) => {
  const pc: PeerConnection = new nodeDataChannel.PeerConnection(name, {
    iceServers: toRtcIceServers(iceServers),
  });
  pc.onLocalDescription((sdp, type) => signaling.send({ kind: 'description', sdp, type }));
  pc.onLocalCandidate((candidate, mid) => signaling.send({ candidate, kind: 'candidate', mid }));
  const unsubscribe = signaling.onMessage((message) => {
    if (message.kind === 'description') pc.setRemoteDescription(message.sdp, message.type);
    else pc.addRemoteCandidate(message.candidate, message.mid);
  });
  return {
    close: () => {
      unsubscribe();
      pc.close();
    },
    /** The kind of path ICE settled on, once it has. */
    link: () => {
      try {
        return classifyLink(pc.getSelectedCandidatePair());
      } catch {
        return undefined;
      }
    },
    pc,
  };
};
