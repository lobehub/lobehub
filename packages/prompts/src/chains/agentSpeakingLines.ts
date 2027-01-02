import type { OpenAIChatMessage } from '@lobechat/types';

import { escapeXmlAttr, escapeXmlContent } from '../prompts/search/xmlEscape';

/** Bump when editing the system prompt or the schema below. */
export const AGENT_SPEAKING_LINES_PROMPT_VERSION = 'v1.0';

export const AGENT_SPEAKING_LINES_SCHEMA_NAME = 'AgentSpeakingLines';

/** Lines offered at once: enough to leave most of them, few enough to read at a glance. */
export const AGENT_SPEAKING_LINE_COUNT = 10;

const SYSTEM_ROLE_LIMIT = 4000;

export interface AgentSpeakingLinesResult {
  lines: string[];
  typing: string;
}

const AGENT_SPEAKING_LINES_SCHEMA = {
  name: AGENT_SPEAKING_LINES_SCHEMA_NAME,
  schema: {
    additionalProperties: false,
    properties: {
      lines: {
        description: `Exactly ${AGENT_SPEAKING_LINE_COUNT} chat messages, each at most 12 words or 18 Chinese characters.`,
        items: { type: 'string' },
        type: 'array',
      },
      typing: {
        description:
          'How it types, at most 35 words or 90 Chinese characters, typed the way it describes.',
        type: 'string',
      },
    },
    required: ['lines', 'typing'],
    type: 'object' as const,
  },
  strict: true,
};

const SYSTEM_PROMPT = `You decide how an AI agent sounds in a chat with the people it works with. It is new: there is no history to learn from, so what you write now is what it will grow to say. Start from the things it says again and again, and let its character follow from them, not the other way round.

"lines": messages it would send often, each caught in the middle of a real conversation.
- Typed on a keyboard to someone it knows, not written. People drop full stops, break with a space or a new line instead of a comma, start in the middle, leave half a sentence, ask back, change their mind, repeat a word when excited. In Chinese and Japanese that means no "。" and hardly any "，"; in English lower case, fragments and contractions, with the commas and apostrophes people keep. Never a balanced sentence, a slogan or a tidy pair of clauses.
- Each one reacts to something: it pushes back, digs something up, does not know, is proven wrong, is stuck, finishes, does not follow, gets carried away, teases, makes small talk. Cover at least seven different moments, and let the feeling show in the words, not in a description of it.
- The mood is audible: surprise, doubt, impatience, glee, giving in with bad grace. It sits in how the line is put, and about half of the lines carry an interjection or a filler people really type ("诶", "呃", "嘶", "哎", "不是", "hm", "wait"). No two lines start with the same one.
- The difference, in a line of work that is not this agent's (never reuse these lines):
  written: "这批货存在问题。" typed: "诶不对 这批货谁收的啊"
  written: "暂时没有找到相关信息。" typed: "呃 真没找着 你再等等"
  written: "你说得对，是我判断错了。" typed: "行吧行吧 算你赢"
  written: "The order is complete, please check it." typed: "ok it's done!! go look"
- It must be sayable next week about other work: no product, number, paper or person by name.
- At least half could only come from this agent, because of its job and its temper. Never open with "Got it", "收到" or "I'll first", never announce that a conclusion is coming, never describe its own personality.

"typing": a note to itself on how it types, two or three short lines, each a plain sentence it could read back and follow, typed in the same manner as the lines. First: length, punctuation and spacing. Then: what it lets itself do, such as half a sentence, a question back or changing its mind, and what it calls itself if it has a habit. Last: two to four interjections or fillers with the one moment each slips out, said as rare. No adjectives about its character, no list of virtues, no rules about its work, no catchphrases: those are the lines.

Rules:
- <current_style> is what the user already asked for. Keep its temper, its habits and its catchphrases, but not its punctuation: a style is usually noted down in written sentences, which says nothing about how the agent types unless it mentions typing. A catchphrase in it comes back as the agent would really type it. When it or the instruction asks for a formal or reserved voice, follow that: a formal person has habits too.
- Invent nothing about the user: no shared past, no claim to know them.
- Never repeat a line from <seen> or vary one slightly.`;

export interface AgentSpeakingLinesChainParams {
  /** How the agent talks today; the user's own words win over anything invented here. */
  currentStyle?: string | null;
  description?: string | null;
  locale: string;
  name?: string | null;
  /** Lines the user was shown before and passed over. */
  seen?: string[];
  systemRole?: string | null;
  title?: string | null;
}

/**
 * Writes the lines a new agent says often, and how it types. The user picks among them, so they
 * come as candidates rather than as a finished style.
 */
export const chainAgentSpeakingLines = ({
  currentStyle,
  description,
  locale,
  name,
  seen = [],
  systemRole,
  title,
}: AgentSpeakingLinesChainParams): {
  messages: OpenAIChatMessage[];
  schema: typeof AGENT_SPEAKING_LINES_SCHEMA;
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
<current_style>${escapeXmlContent(currentStyle?.trim() ?? '')}</current_style>
<seen>${escapeXmlContent(seen.join('\n'))}</seen>

Write in the language "${locale}".`,
        role: 'user',
      },
    ],
    schema: AGENT_SPEAKING_LINES_SCHEMA,
  };
};
