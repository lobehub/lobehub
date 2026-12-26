'use client';

import { type EmojiPickerProps, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';

import { CHIEF_AGENT_ARTWORKS, type ChiefAgentArtwork } from './artwork';

type EmojiPickerCustomTab = NonNullable<EmojiPickerProps['customTabs']>[number];

const COLUMNS = 8;
const GAP = 6;
const TILE = 32;

/** A persona's `#RRGGBB` at 19% behind its transparent picture. */
const tintFill = (tint: string) => `${tint}30`;

const findArtwork = (avatar?: string | null) =>
  avatar ? CHIEF_AGENT_ARTWORKS.find((item) => item.avatar === avatar) : undefined;

const PersonaFace = ({ artwork, size }: { artwork: ChiefAgentArtwork; size: number }) => (
  <img
    alt={''}
    draggable={false}
    height={size}
    src={artwork.avatar}
    width={size}
    style={{
      background: tintFill(artwork.tint),
      borderRadius: '50%',
      display: 'block',
      objectFit: 'cover',
    }}
  />
);

interface PersonaGridProps {
  onChange: (avatar: string) => void;
  value?: string | null;
}

const PersonaGrid = ({ onChange, value }: PersonaGridProps) => {
  const picked = findArtwork(value);

  return (
    <div
      role={'radiogroup'}
      style={{
        display: 'grid',
        gap: GAP,
        gridTemplateColumns: `repeat(${COLUMNS}, ${TILE}px)`,
        justifyContent: 'center',
        padding: '16px 12px',
      }}
    >
      {CHIEF_AGENT_ARTWORKS.map((artwork) => {
        const selected = artwork.id === picked?.id;
        return (
          <button
            aria-checked={selected}
            aria-label={artwork.id}
            key={artwork.id}
            role={'radio'}
            type={'button'}
            style={{
              background: 'none',
              border: 'none',
              borderRadius: '50%',
              boxShadow: selected ? `0 0 0 2px ${cssVar.colorText}` : undefined,
              cursor: 'pointer',
              height: TILE,
              padding: 0,
              width: TILE,
            }}
            onClick={() => onChange(artwork.avatar)}
          >
            <PersonaFace artwork={artwork} size={TILE} />
          </button>
        );
      })}
    </div>
  );
};

/**
 * The `EmojiPicker` tab for the illustrated looks the Chief Agent wears in onboarding and on
 * Home, offered to any Agent. A pick is the picture's URL, stored like an uploaded avatar, so the
 * Agent wears the same file on every client; an avatar that is one of them opens on this tab.
 */
export const createAgentPersonaTab = (title: string): EmojiPickerCustomTab => ({
  label: (
    <Tooltip title={title}>
      <span style={{ display: 'inline-flex' }}>
        <PersonaFace artwork={CHIEF_AGENT_ARTWORKS[0]} size={22} />
      </span>
    </Tooltip>
  ),
  placement: 'start',
  render: (handleAvatarChange, avatar) => (
    <PersonaGrid value={avatar} onChange={(next) => handleAvatarChange(next)} />
  ),
  renderValue: (avatar, size) => {
    const artwork = findArtwork(avatar);
    return artwork ? <PersonaFace artwork={artwork} size={size} /> : undefined;
  },
  value: 'agent-persona',
});
