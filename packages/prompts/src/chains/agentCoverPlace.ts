import type { AgentProfile, OpenAIChatMessage } from '@lobechat/types';

import { escapeXmlAttr, escapeXmlContent } from '../prompts/search/xmlEscape';

/** Bump when editing the system prompt or the schema below. */
export const AGENT_COVER_PLACE_PROMPT_VERSION = 'v1';

export const AGENT_COVER_PLACE_SCHEMA_NAME = 'AgentCoverPlace';

const SYSTEM_ROLE_LIMIT = 2000;

/** Several, so that generating again brings another picture. */
export interface AgentCoverPlaceResult {
  places: string[];
}

const AGENT_COVER_PLACE_SCHEMA = {
  name: AGENT_COVER_PLACE_SCHEMA_NAME,
  schema: {
    additionalProperties: false,
    properties: {
      places: {
        description: 'Exactly 4 places, each one English noun phrase of 12 to 30 words.',
        items: { type: 'string' },
        type: 'array',
      },
    },
    required: ['places'],
    type: 'object' as const,
  },
  strict: true,
};

const SYSTEM_PROMPT = `You choose the scenery painted on the wide banner behind an AI agent's portrait. A friend who knows the character should see the banner and say "of course, that is where you would find them".

Rules:
- Each place grows out of something specific in <card>: a belonging, a habit, a trait, a colour of the clothes. Ask where that thing is grown, made, used, sold, heard or needed. Without a card, work from the job, but never paint the office it is done in.
- The four places start from different details and differ in kind: not four landscapes, not four towns. Vary season, hour and weather too.
- Name the one thing from the card that belongs to the scenery itself, large or many enough to be recognised in a strip six times as wide as tall: an orchard heavy with fruit, a row of kites over a beach.
- It is a wide view outdoors, from a distance, with depth and air, never a shop window or a close-up. Say what fills the width, the light and the weather.
- Nobody is there: no people, no figures, no animals in the foreground.
- No desks, screens, papers, signs or anything with writing on it. No science fiction, no outer space, no glowing data.
- No sunrise, no sunset and no sun low over water: every other banner has one.
- Do not explain, and do not mention the character, the agent or the painting style.`;

export interface AgentCoverPlaceChainParams {
  description?: string | null;
  name?: string | null;
  profile?: AgentProfile;
  systemRole?: string | null;
  title?: string | null;
}

/** Builds the messages and the schema for choosing what an agent's cover shows. */
export const chainAgentCoverPlace = ({
  description,
  name,
  profile,
  systemRole,
  title,
}: AgentCoverPlaceChainParams): {
  messages: OpenAIChatMessage[];
  schema: typeof AGENT_COVER_PLACE_SCHEMA;
} => {
  const attributes = [
    name?.trim() && ` name="${escapeXmlAttr(name.trim())}"`,
    title?.trim() && ` role="${escapeXmlAttr(title.trim())}"`,
  ].filter(Boolean);
  const { artworkDirection, catchphrase, characterNotes, personaTraits } = profile ?? {};
  const card = Object.fromEntries(
    Object.entries({
      appearance: artworkDirection,
      catchphrase,
      notes: characterNotes?.length ? characterNotes : undefined,
      traits: personaTraits?.length ? personaTraits : undefined,
    }).filter(([, value]) => value !== undefined),
  );

  return {
    messages: [
      { content: SYSTEM_PROMPT, role: 'system' },
      {
        content: `<agent${attributes.join('')}>
<description>${escapeXmlContent(description?.trim() ?? '')}</description>
<instruction>${escapeXmlContent(systemRole?.trim().slice(0, SYSTEM_ROLE_LIMIT) ?? '')}</instruction>
</agent>
<card>${escapeXmlContent(JSON.stringify(card))}</card>

List exactly 4 places, written in English.`,
        role: 'user',
      },
    ],
    schema: AGENT_COVER_PLACE_SCHEMA,
  };
};
