import type { AgentProfile } from '@lobechat/types';

import { escapeXmlAttr, escapeXmlContent } from '../search/xmlEscape';

const SYSTEM_ROLE_LIMIT = 1200;

export interface CharacterSheetPromptInput {
  description?: string | null;
  name?: string | null;
  profile?: AgentProfile;
  /** The agent's current artwork: the sheet draws this same character. */
  referenceImageUrl?: string | null;
  /** The style in words, for an agent with no artwork to follow yet. */
  styleDirection?: string;
  styleReferenceImageUrls?: string[] | null;
  systemRole?: string | null;
  title?: string | null;
}

const LAYOUT_DIRECTION = `Layout, on one landscape canvas:
- Left half: the full figure three times, side by side at the same height on the same ground line: front view, three-quarter view, back view. Head and shoes are inside the canvas, standing relaxed, brows relaxed, eyes friendly.
- Upper right: four head-and-shoulders drawings in a 2 by 2 grid, each a clearly different expression that fits the notes above.
- Lower right: only the objects the notes above are titled after, drawn large, each on its own; add no others. When no note is titled after an object, draw two everyday objects that fit the job.
- Bottom right corner: one row of five plain round colour swatches taken from the character.
Leave clear empty space between all of them; nothing overlaps or touches the canvas edge.`;

/**
 * The card is printed on the paper of its sheet: it has to be the same everywhere for the drawing to
 * have no edge, and pale enough for dark text. Models fall back to cream unless told otherwise.
 */
const CANVAS_DIRECTION = `The whole background is one flat, uniform, very pale tint that belongs to this character: take the main colour of the outfit and dilute it until it is almost white, with every RGB channel above 215. A black or grey outfit gives a pale cool grey. Never cream, beige or ivory, unless the outfit itself is yellow or brown. The colour is the same in all four corners: no gradient, no texture, no panels, no frames, no scenery. Draw no words, letters, numbers, labels, arrows, logos or signatures anywhere. Face, hair, body, outfit and accessories are identical in every drawing.`;

/** The landscape character sheet: angles, expressions, props and palette of one character. */
export const buildCharacterSheetPrompt = ({
  description,
  name,
  profile,
  referenceImageUrl,
  styleDirection,
  styleReferenceImageUrls,
  systemRole,
  title,
}: CharacterSheetPromptInput): string => {
  const attributes = [
    name?.trim() && ` name="${escapeXmlAttr(name.trim())}"`,
    title?.trim() && ` role="${escapeXmlAttr(title.trim())}"`,
    profile?.gender && ` gender="${profile.gender}"`,
    profile?.mbti && ` mbti="${escapeXmlAttr(profile.mbti)}"`,
  ].filter(Boolean);
  const notes = (profile?.characterNotes ?? [])
    .map((note) => [note.title, note.description].filter(Boolean).join(': '))
    .filter(Boolean)
    .join('\n');
  const details = [
    description?.trim() && `<description>${escapeXmlContent(description.trim())}</description>`,
    systemRole?.trim() &&
      `<instruction>${escapeXmlContent(systemRole.trim().slice(0, SYSTEM_ROLE_LIMIT))}</instruction>`,
    profile?.artworkDirection?.trim() &&
      `<appearance>${escapeXmlContent(profile.artworkDirection.trim())}</appearance>`,
    notes && `<notes>${escapeXmlContent(notes)}</notes>`,
  ].filter(Boolean);

  const styleReferences = styleReferenceImageUrls?.length ?? 0;
  const characterDirection = referenceImageUrl
    ? 'The attached image is this character. Draw exactly the same one: same face, hair, body type, outfit, accessories, colours and rendering style. Where it shows only the upper body, extend the outfit naturally down to the shoes. Take nothing else from it; ignore its background.'
    : [
        'Design one likeable character for this agent, with an outfit that suits the job.',
        styleDirection,
        styleReferences > 0 &&
          'Use the attached images only for their medium, line quality, palette and finish; do not copy the people, clothes or objects in them.',
      ]
        .filter(Boolean)
        .join(' ');

  return `Draw a character design sheet, like the model sheets animation studios make, for the character of the AI agent below.

<agent${attributes.join('')}>${details.join('')}</agent>

${characterDirection}

${LAYOUT_DIRECTION}

${CANVAS_DIRECTION}`;
};
