import { imageUrl, OPS_ASSETS_BASE_URL } from '@lobechat/const';
import type { AgentArtworkStyle, AgentAvatarStyle } from '@lobechat/prompts';
import { isAgentAvatarStyle } from '@lobechat/prompts';

import { CHIEF_AGENT_ARTWORKS, DEFAULT_CHIEF_AGENT_ARTWORK } from '@/features/ChiefAgent/artwork';

import { STYLE_GALLERY } from './styleGallery';

/**
 * Three hue-diverse official mascots. Enough images to pin the rendering
 * style, while the variety keeps the model from copying one character
 * instead of inventing a subject for the agent.
 */
const REFERENCE_IDS = new Set(['lobe', 'byte', 'buttercup']);

export const LOBE_STYLE_REFERENCE_IMAGE_URLS = CHIEF_AGENT_ARTWORKS.filter((item) =>
  REFERENCE_IDS.has(item.id),
).map((item) => item.avatar);

const AVATAR_STYLE_BASE_URL = `${OPS_ASSETS_BASE_URL}/agent-avatar-styles/v1`;

/** Every avatar style ships one male and one female sample, at 1024 and 256 px. */
const avatarStyleImageUrl = (
  style: AgentAvatarStyle,
  sample: 'female' | 'male',
  size: 'full' | 'thumb',
) => `${AVATAR_STYLE_BASE_URL}/${style}-${sample}${size === 'thumb' ? '-thumb' : ''}.webp`;

const LOBE_STYLE_PREVIEW =
  CHIEF_AGENT_ARTWORKS.find((item) => item.id === 'sienna')?.avatar ??
  DEFAULT_CHIEF_AGENT_ARTWORK.avatar;

const GALLERY_AVATAR_STYLES = STYLE_GALLERY.filter(isAgentAvatarStyle);

/** The picture that stands for a style in the gallery. */
export const stylePreviewImageUrl = (style: AgentArtworkStyle): string => {
  // Alternate the two samples so the gallery does not read as one person repeated.
  if (isAgentAvatarStyle(style))
    return avatarStyleImageUrl(
      style,
      GALLERY_AVATAR_STYLES.indexOf(style) % 2 === 0 ? 'male' : 'female',
      'thumb',
    );
  if (style === 'lobe') return LOBE_STYLE_PREVIEW;

  return imageUrl(`agent-artwork-styles/style-${style}.webp`);
};

const lineArtReferenceImageUrl = (appOrigin: string) =>
  new URL(imageUrl('agent-artwork-styles/line-art-reference.webp'), appOrigin).toString();

export const styleReferencesForArtworkStyle = (
  style: AgentArtworkStyle,
  appOrigin?: string,
): string[] | undefined => {
  if (isAgentAvatarStyle(style))
    return [
      avatarStyleImageUrl(style, 'male', 'full'),
      avatarStyleImageUrl(style, 'female', 'full'),
    ];
  if (style === 'lobe') return LOBE_STYLE_REFERENCE_IMAGE_URLS;

  return style === 'lineArt' && appOrigin ? [lineArtReferenceImageUrl(appOrigin)] : undefined;
};
