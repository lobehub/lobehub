import { escapeXmlAttr } from '../search/xmlEscape';

export interface SpeakerInfo {
  avatar?: string;
  id: string;
  nickname?: string;
  username?: string;
}

export const formatSpeakerTag = (speaker: SpeakerInfo): string => {
  const attrs: string[] = [`id="${escapeXmlAttr(speaker.id)}"`];

  if (speaker.username) {
    attrs.push(`username="${escapeXmlAttr(speaker.username)}"`);
  }
  if (speaker.nickname) {
    attrs.push(`nickname="${escapeXmlAttr(speaker.nickname)}"`);
  }
  if (speaker.avatar) {
    attrs.push(`avatar="${escapeXmlAttr(speaker.avatar)}"`);
  }

  return `<speaker ${attrs.join(' ')} />`;
};

export const formatSpeakerMessage = (speaker: SpeakerInfo, content: string): string => {
  return `${formatSpeakerTag(speaker)}\n${content}`;
};
