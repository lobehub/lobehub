import type { AgentProfile, OpenAIChatMessage } from '@lobechat/types';
import { AGENT_CHARACTER_NOTE_COUNT, MBTI_TYPES, ZODIAC_SIGNS } from '@lobechat/types';

import { escapeXmlAttr, escapeXmlContent } from '../prompts/search/xmlEscape';

/** Bump when editing the system prompt or the schema below. */
export const AGENT_CHARACTER_CARD_PROMPT_VERSION = 'v1.2';

export const AGENT_CHARACTER_CARD_SCHEMA_NAME = 'AgentCharacterCard';

const SYSTEM_ROLE_LIMIT = 4000;

/** What the model returns; `gender` is `unknown` when nothing in the input states it. */
export interface AgentCharacterCardResult {
  catchphrase: string;
  gender: 'female' | 'male' | 'neutral' | 'unknown';
  mbti: string;
  notes: { description: string; title: string }[];
  traits: string[];
  zodiac: string;
}

const AGENT_CHARACTER_CARD_SCHEMA = {
  name: AGENT_CHARACTER_CARD_SCHEMA_NAME,
  schema: {
    additionalProperties: false,
    properties: {
      catchphrase: {
        description:
          'One spoken line, at most 12 words or 18 Chinese characters. No quotation marks.',
        type: 'string',
      },
      gender: {
        description: 'Only what the input states; otherwise "unknown".',
        enum: ['female', 'male', 'neutral', 'unknown'],
        type: 'string',
      },
      mbti: { enum: [...MBTI_TYPES], type: 'string' },
      notes: {
        description: `Exactly ${AGENT_CHARACTER_NOTE_COUNT} notes: first two habits, then two objects the character carries.`,
        items: {
          additionalProperties: false,
          properties: {
            description: {
              description: 'At most 15 words or 28 Chinese characters.',
              type: 'string',
            },
            title: {
              description: 'At most 3 words or 6 Chinese characters, no punctuation.',
              type: 'string',
            },
          },
          required: ['title', 'description'],
          type: 'object',
        },
        type: 'array',
      },
      traits: {
        description:
          'Exactly 3 labels, each at most 2 words or 4 Chinese characters, no punctuation.',
        items: { type: 'string' },
        type: 'array',
      },
      zodiac: { enum: [...ZODIAC_SIGNS], type: 'string' },
    },
    required: ['catchphrase', 'gender', 'mbti', 'notes', 'traits', 'zodiac'],
    type: 'object' as const,
  },
  strict: true,
};

const SYSTEM_PROMPT = `You write the text of a character card for an AI agent, the way an animator writes the notes beside a character sheet: a person readers would recognise after one glance, not a list of virtues.

Rules:
- Everything grows out of this agent's own job and way of working. A line that would fit any other agent is wrong.
- <speaking_style> is how this agent talks, chosen by the user, and the card grows out of it. Ask of each line in it what kind of person says that so often, and let the habits and objects be the answer; a detail that explains no line is left out. The catchphrase is one of those lines word for word, spacing and missing punctuation included, or the shortest natural part of it; the notes are captions and keep standard punctuation. When the style is empty, work from the job alone.
- A habit is something you could film. The first shows in how it deals with people, the second is its small flaw. Never write an adjective such as "professional", "reliable" or "efficient".
- The traits are what a friend would call it to its face: blunt, a little teasing, at least one of them a flaw. Each says something different, and none is a praise word from a job advert.
- The first object belongs to the job. The second has nothing to do with work and says who this is: a snack, a keepsake, a toy.
- An object is a real, everyday thing with a silhouette that is easy to draw, worn or altered by use. Never a hologram, a glowing screen or a robot part.
- Everything fits in a narrow column beside the drawing, so keep to the lengths in the schema and leave detail out: one fact per note is enough.
- Descriptions are plain and a little dry. No exclamation marks, no metaphors, no slogans.
- Invent nothing about the user: no shared past, no family, no claim to know them. Promise no skill the input does not give the agent.
- Do not use a gendered pronoun unless the input states the gender.
- When <known> already fixes a field, repeat its value and keep the rest consistent with it.`;

export interface AgentCharacterCardChainParams {
  description?: string | null;
  locale: string;
  name?: string | null;
  profile?: AgentProfile;
  /** How it talks. Set before the card is written, so the card explains the voice. */
  speakingStyle?: string | null;
  systemRole?: string | null;
  title?: string | null;
}

/** Builds the messages and the schema for writing one agent's character card. */
export const chainAgentCharacterCard = ({
  description,
  locale,
  name,
  profile,
  speakingStyle,
  systemRole,
  title,
}: AgentCharacterCardChainParams): {
  messages: OpenAIChatMessage[];
  schema: typeof AGENT_CHARACTER_CARD_SCHEMA;
} => {
  const attributes = [
    name?.trim() && `name="${escapeXmlAttr(name.trim())}"`,
    title?.trim() && `role="${escapeXmlAttr(title.trim())}"`,
  ].filter(Boolean);
  const { artworkDirection, catchphrase, characterNotes, gender, mbti, personaTraits, zodiac } =
    profile ?? {};
  const known = Object.fromEntries(
    Object.entries({
      appearance: artworkDirection,
      catchphrase,
      gender,
      mbti,
      notes: characterNotes?.length ? characterNotes : undefined,
      traits: personaTraits?.length ? personaTraits : undefined,
      zodiac,
    }).filter(([, value]) => value !== undefined),
  );

  return {
    messages: [
      { content: SYSTEM_PROMPT, role: 'system' },
      {
        content: `<agent ${attributes.join(' ')}>
<description>${escapeXmlContent(description?.trim() ?? '')}</description>
<instruction>${escapeXmlContent(systemRole?.trim().slice(0, SYSTEM_ROLE_LIMIT) ?? '')}</instruction>
</agent>
<speaking_style>${escapeXmlContent(speakingStyle?.trim() ?? '')}</speaking_style>
<known>${escapeXmlContent(JSON.stringify(known))}</known>

Write the card in the language "${locale}".`,
        role: 'user',
      },
    ],
    schema: AGENT_CHARACTER_CARD_SCHEMA,
  };
};
