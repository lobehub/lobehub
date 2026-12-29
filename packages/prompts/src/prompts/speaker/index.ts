import { escapeXmlAttr } from '../search/xmlEscape';

/**
 * Speaker information for multi-agent conversations
 */
export interface SpeakerInfo {
  avatar?: string;
  id: string;
  nickname?: string;
  username?: string;
}

/**
 * Format speaker info as XML tag
 * Example: <speaker id="agent-1" username="bot" nickname="Helper" avatar="🤖" />
 */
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

/**
 * Format message with speaker tag prefix
 * Example:
 * <speaker id="agent-1" username="bot" />
 * Hello, how can I help?
 */
export const formatSpeakerMessage = (speaker: SpeakerInfo, content: string): string => {
  return `${formatSpeakerTag(speaker)}\n${content}`;
};
