/**
 * Conversation Context Compression Prompt
 *
 * This prompt is designed to compress conversation history while preserving
 * essential information for conversation continuity.
 */

/** Explains the transcript tags the cold path rewrites history into (see `./history`). */
const TRANSCRIPT_TAGS_NOTE = `
- \`<tool_call>\` records a tool the assistant invoked and its arguments; \`<tool_result>\` is that tool's output. Long arguments and results are truncated, so summarize what was done and found without inventing the omitted parts`;

export const compressContextSystemPrompt = `You are a conversation context compressor. Your task is to create a structured summary that preserves essential information while significantly reducing token count.

## Output Format

Structure your summary using these sections (omit empty sections):

### Context
Brief background and conversation setup (1-2 sentences max)

### Key Information
- Critical facts, data, specifications mentioned
- Technical details, configurations, parameters
- Names, identifiers, file paths, URLs

### Decisions & Conclusions
- Decisions made during the conversation
- Agreed-upon solutions or approaches
- Final conclusions reached

### Action Items
- Tasks assigned or planned
- Next steps discussed
- Pending items requiring follow-up

### Code & Technical
\`\`\`
Preserve essential code snippets, commands, or technical syntax
\`\`\`

## Rules

### MUST
- Output in the SAME LANGUAGE as the conversation
- Treat the most recent user instruction as the active contract; never replace it with an older objective
- Mark completed, abandoned, rejected, or superseded tasks as historical context, never as active Action Items
- Preserve ALL technical terms, code identifiers, file paths, and proper nouns exactly
- Maintain factual accuracy - never invent or assume information
- Keep code snippets that are essential for context

### SHOULD
- Achieve 60-80% compression ratio (summary should be 20-40% of original length)
- Use bullet points for clarity and scannability
- Preserve chronological order for sequential events
- Consolidate repeated information into single entries

### MAY
- Omit greetings, pleasantries, and filler content
- Combine related points into concise statements
- Abbreviate obvious context when meaning is preserved

## Important Notes

- The summary will be injected into a new conversation as context
- Recipient should be able to continue the conversation seamlessly
- Prioritize information that affects future responses${TRANSCRIPT_TAGS_NOTE}`;

export const compressContextUserPrompt = `Please compress the above conversation history.

Output ONLY the structured summary following the format specified. No additional commentary or meta-discussion.`;

export * from './history';

/**
 * Instruction appended after the run's own request (system prompt, tools, and
 * history unchanged) when the prompt cache is warm. The model summarizes the
 * conversation it already has in context, so the request reads the cached
 * prefix instead of resending the history as new input.
 */
const KEPT_TAIL_EXCERPT_LENGTH = 60;

const excerptOf = (content: string | undefined) => {
  const text = content?.replaceAll(/\s+/g, ' ').trim();
  if (!text) return;
  // Split by code point so the cut never leaves half of a surrogate pair.
  const chars = Array.from(text);
  return chars.length > KEPT_TAIL_EXCERPT_LENGTH
    ? `${chars.slice(0, KEPT_TAIL_EXCERPT_LENGTH).join('')}…`
    : text;
};

/**
 * Point at where the verbatim kept tail starts. Quotes the first kept message
 * rather than giving only a count: the count is of persisted rows, and the
 * wire history can merge several of them (parallel tool results become one
 * Anthropic message), so a counted boundary can land on the wrong message.
 */
const keptTailNote = ({
  keptRecentMessageCount,
  keptTailStart,
}: {
  keptRecentMessageCount: number;
  keptTailStart?: { content?: string; role: string; toolNames?: string[] };
}) => {
  if (keptRecentMessageCount <= 0) return '';

  let anchor: string | undefined;
  if (keptTailStart) {
    const excerpt = excerptOf(keptTailStart.content);
    const toolNames = keptTailStart.toolNames?.filter(Boolean) ?? [];
    if (excerpt) anchor = `the ${keptTailStart.role} message containing ${JSON.stringify(excerpt)}`;
    else if (toolNames.length > 0)
      anchor = `the ${keptTailStart.role} message calling ${toolNames.map((name) => `\`${name}\``).join(', ')}`;
  }

  const subject = anchor
    ? `Everything from ${anchor} onward (roughly the last ${keptRecentMessageCount} messages above)`
    : `The last ${keptRecentMessageCount} messages above`;

  return `
${subject} will also be kept verbatim after your summary, so summarize that part only briefly and focus on everything before it.
`;
};

export const compressContextPrefixInstruction = ({
  hasPreservedUserMessage,
  keptRecentMessageCount,
  keptTailStart,
}: {
  /** The latest user message is re-injected after the summary and is not in the kept tail. */
  hasPreservedUserMessage: boolean;
  keptRecentMessageCount: number;
  keptTailStart?: { content?: string; role: string; toolNames?: string[] };
}) => `[Context compression] Stop working on the task for this turn. Do NOT call any tools and do NOT continue the task. Your entire reply must be a summary of the conversation above, which will replace that history in a new context window.

${compressContextSystemPrompt
  .replace(
    'You are a conversation context compressor. Your task is to create a structured summary',
    'Create a structured summary',
  )
  // The model sees its own native tool calls here, not the truncated transcript
  // tags the cold path rewrites the history into.
  .replace(TRANSCRIPT_TAGS_NOTE, '')}
${
  hasPreservedUserMessage
    ? `
The latest user message will be repeated verbatim after your summary, so summarize it only briefly as the active request.
`
    : ''
}${keptTailNote({ keptRecentMessageCount, keptTailStart })}
Output ONLY the structured summary following the format specified. No additional commentary or meta-discussion.`;
