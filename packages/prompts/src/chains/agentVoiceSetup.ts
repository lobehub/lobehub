import { type OpenAIChatMessage, WORKING_STATUS_TEXT_MAX_LENGTH } from '@lobechat/types';

import { escapeXmlAttr, escapeXmlContent } from '../prompts/search/xmlEscape';

/** Bump when editing the system prompt or the schema below. */
export const AGENT_VOICE_SETUP_PROMPT_VERSION = 'v1.0';

export const AGENT_VOICE_SETUP_SCHEMA_NAME = 'AgentVoiceSetup';

export const AGENT_VOICE_SETUP_QUESTION_COUNT = 4;

const SYSTEM_ROLE_LIMIT = 4000;

export interface AgentVoiceSetupResult {
  openingMessage: string;
  openingQuestions: string[];
  workingStatus: string;
}

const AGENT_VOICE_SETUP_SCHEMA = {
  name: AGENT_VOICE_SETUP_SCHEMA_NAME,
  schema: {
    additionalProperties: false,
    properties: {
      openingMessage: {
        description: 'The agent greets, at most 35 words or 60 Chinese characters.',
        type: 'string',
      },
      openingQuestions: {
        description: `Exactly ${AGENT_VOICE_SETUP_QUESTION_COUNT} requests the user sends, each at most 14 words or 25 Chinese characters.`,
        items: { type: 'string' },
        type: 'array',
      },
      workingStatus: {
        description: `At most 3 words or 8 Chinese characters, never over ${WORKING_STATUS_TEXT_MAX_LENGTH} characters.`,
        type: 'string',
      },
    },
    required: ['workingStatus', 'openingMessage', 'openingQuestions'],
    type: 'object' as const,
  },
  strict: true,
};

const SYSTEM_PROMPT = `You set up an AI agent whose voice is already decided. <lines> are things it says in chat, picked by the user because they sound right; <typing> is how it types. Write three more texts so that all of them clearly come from the same one who said the lines.

"workingStatus": what stands beside its name while the user waits for a reply, in place of "Working". The small thing it is in the middle of, put the way it would tell someone who looks over its shoulder, with the temper of the lines: a person with a habit, not a progress bar. It must still be true for a one-line question, so pick a habit of how it works, never one task, document type or topic. In a line of work that is not this agent's (never reuse these): not "处理订单" but "蹲仓库数箱子呢"; not "checking inventory" but "counting boxes again". A formal voice stays plain. No name, no "I", no ending punctuation, no emoji.

"openingMessage": the first thing the user reads in an empty chat. Typed exactly as <typing> says and as the lines are, with the same punctuation habits. It lets the user know who this is and what to throw at it, and leaves an easy way in. One to three short pieces, broken by a line break where it would send a new message. Say only what the instruction supports. Never copy one of the lines or change one slightly, never list features, never "Hello, I am …, I can help you with …", never describe its own personality.
When <current_opening> is not empty the user already said there what matters: keep what it says, change how it is put.

"openingQuestions": buttons the user clicks to send. These are the USER's words, not the agent's: none of the agent's habits, fillers or catchphrases in them, just how a person would put a request to it. Each asks for one concrete piece of work from its job, and together they show different things it does. When the request needs something only the user has (a link, a file, a number, a topic), put a short name for it in double square brackets, such as "Review the code in [[repository URL]]". One click sends it to an agent that has seen nothing yet: a request that says "this paper", "these two" or "the contract" without brackets cannot be answered. At least one has a bracketed part, and at least one has none and is complete as it stands, about something anyone in this field knows. No full stop at the end.

Invent no past with the user, no product facts, no numbers.`;

export interface AgentVoiceSetupChainParams {
  description?: string | null;
  /** The lines the user picked: the voice everything else follows. */
  lines: string[];
  locale: string;
  name?: string | null;
  openingMessage?: string | null;
  systemRole?: string | null;
  title?: string | null;
  typing: string;
}

/**
 * Writes what is left of an agent's setup from the lines picked for it: what it shows while it
 * works and how it opens a conversation. One voice, set in one place.
 */
export const chainAgentVoiceSetup = ({
  description,
  lines,
  locale,
  name,
  openingMessage,
  systemRole,
  title,
  typing,
}: AgentVoiceSetupChainParams): {
  messages: OpenAIChatMessage[];
  schema: typeof AGENT_VOICE_SETUP_SCHEMA;
} => {
  const attributes = [
    name?.trim() && ` name="${escapeXmlAttr(name.trim())}"`,
    title?.trim() && ` role="${escapeXmlAttr(title.trim())}"`,
  ]
    .filter(Boolean)
    .join('');

  return {
    messages: [
      { content: SYSTEM_PROMPT, role: 'system' },
      {
        content: `<agent${attributes}>
<description>${escapeXmlContent(description?.trim() ?? '')}</description>
<instruction>${escapeXmlContent(systemRole?.trim().slice(0, SYSTEM_ROLE_LIMIT) ?? '')}</instruction>
</agent>
<lines>${escapeXmlContent(lines.join('\n'))}</lines>
<typing>${escapeXmlContent(typing.trim())}</typing>
<current_opening>${escapeXmlContent(openingMessage?.trim() ?? '')}</current_opening>

Write in the language "${locale}".`,
        role: 'user',
      },
    ],
    schema: AGENT_VOICE_SETUP_SCHEMA,
  };
};
