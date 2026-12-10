/**
 * Conversation Context Compression Prompt
 *
 * The summary is a hand-off: it replaces the earlier history in the context of
 * the model that keeps working on the conversation, so it records the state that
 * model needs rather than a shortened transcript. Users see the same text in the
 * compressed-history card, so it is written as a neutral third-person snapshot.
 *
 * The system prompt is static; everything that varies per compression (first
 * compression or update, whether recent messages stay verbatim) goes into the
 * user message built by `buildCompressContextUserPrompt`.
 */

/** Explains the transcript tags the cold path rewrites history into (see `./history`). */
const TRANSCRIPT_TAGS_RULE = ` \`<tool_call>\` records a tool the assistant invoked with its arguments and \`<tool_result>\` that tool's output; long ones are cut short, so record only what they confirm and do not fill in omitted parts.`;

const SNAPSHOT_OPENING =
  'You write the context snapshot of a conversation between a user and an AI assistant.';

export const compressContextSystemPrompt = `${SNAPSHOT_OPENING} The conversation has grown too long, so its earlier part will be replaced by your snapshot. The assistant will continue from the snapshot alone, without the original messages, and the user can read the snapshot too.

Write it as a hand-off: everything the assistant needs to keep working without asking the user again or redoing finished work, and nothing it does not need.

## Format

Use these sections in this order and omit any section with nothing to record. Translate the headings into the conversation's language.

### Goal
What the user is trying to achieve overall, and the current request if it narrows that goal.

### User Constraints & Preferences
Requirements, preferences and corrections the user stated, in their own terms where wording matters (exact names, formats, limits, tone, things to avoid). Include approaches the user or the assistant rejected, with the reason, so they are not proposed again.

### Key Facts & Decisions
Facts established and decisions made that later work depends on: names, identifiers, file paths, URLs, commands, numbers, versions, configuration, sources and quotes, conclusions reached. Keep the URL of every source the work cites or relies on. Keep word for word any text the user is still working on or will reuse (drafts, templates, prompt or memory blocks, configuration, short code or commands) when it is short enough to carry; for a long one, keep its structure and the parts still being changed.

### Progress
- **Done**: what is finished, with its result.
- **In Progress**: what was underway when the history ends, and how far it got.
- **Blocked**: what cannot proceed, and what it is waiting on.

### Errors & Fixes
Errors or dead ends met, and what fixed or bypassed them, so they are not repeated.

### Next Step
The immediate next action, if one follows from the conversation.

## Rules

- Write in the language of the conversation.
- Write in the neutral third person ("The user asked…", "The assistant changed…"). Do not address the user or the assistant, and do not say this is a summary.
- Record only what the conversation shows. Never invent or guess details.${TRANSCRIPT_TAGS_RULE}
- Preserve identifiers, file paths, URLs, names, numbers and technical terms exactly.
- The latest user instruction defines the current task. Never revive an objective the user later changed, dropped or replaced.
- Record the state as of the end of the history, not an intermediate one: a file deleted and later recreated exists; a question later answered is answered.
- Never list finished, abandoned or superseded work as In Progress or as the Next Step.
- Fit the length to the amount of state worth keeping: a few lines for a short chat, more for long multi-step work. Prefer dense bullet points; drop greetings, filler, step-by-step narration and raw tool output whose relevant parts are already recorded.
- These sections fit tasks of any kind, not only coding: research, writing, planning, analysis or conversation. For writing, keep the agreed outline, style and completed parts; for research, keep sources, findings and open questions.
- Output only the snapshot, with no preamble, closing remarks or questions.`;

export interface CompressContextUserPromptOptions {
  /** A snapshot of earlier history exists and this run updates it. */
  hasExistingSummary?: boolean;
  /**
   * Recent messages stay verbatim after the snapshot (the kept tail of a long
   * run, or the latest user message), so the snapshot leads into them instead
   * of covering them.
   */
  hasKeptRecentHistory?: boolean;
}

const firstCompressionInstruction = `Write the snapshot of the conversation above.`;

const updateInstruction = `The earlier history was already compressed into the snapshot(s) in <existing_summary>, possibly more than one, oldest first; <chat_history> holds what happened after them. Write one updated snapshot that replaces them all:
- Keep everything from the existing snapshot(s) that still holds: goals, constraints, preferences, rejected approaches, facts, paths and identifiers.
- Merge in the new history. Move work that has since finished to Done, and update In Progress, Blocked and Next Step to the latest state.
- Remove decisions, plans and facts the new history reverses or makes obsolete, instead of keeping both versions.
- Shorten old Done items that no longer affect the remaining work, but keep their outcomes.`;

<<<<<<< HEAD
const keptRecentHistoryInstruction = `The most recent messages of the conversation are not included above; they stay word for word right after the snapshot. Write the snapshot up to where the history above ends, so that it leads into them; do not guess at what they contain.`;
=======
- The summary will be injected into a new conversation as context
- Recipient should be able to continue the conversation seamlessly
- Prioritize information that affects future responses
- \`<tool_call>\` records a tool the assistant invoked and its arguments; \`<tool_result>\` is that tool's output. Long arguments and results are truncated, so summarize what was done and found without inventing the omitted parts`;
>>>>>>> origin/main

/**
 * The instruction that follows the history in the user message. Kept separate
 * from the static system prompt so per-compression differences do not change it.
 */
export const buildCompressContextUserPrompt = ({
  hasExistingSummary,
  hasKeptRecentHistory,
}: CompressContextUserPromptOptions = {}) =>
  [
    hasExistingSummary ? updateInstruction : firstCompressionInstruction,
    hasKeptRecentHistory && keptRecentHistoryInstruction,
    'Output only the snapshot, in the format and language the instructions specify.',
  ]
    .filter(Boolean)
    .join('\n\n');

<<<<<<< HEAD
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
${subject} will also be kept verbatim after your snapshot, so record that part only briefly and focus on everything before it.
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
}) => `[Context compression] Stop working on the task for this turn. Do NOT call any tools and do NOT continue the task. Your entire reply must be a context snapshot of the conversation above, which will replace that history in a new context window.

${compressContextSystemPrompt
  .replace(
    SNAPSHOT_OPENING,
    'Write the context snapshot of the conversation above between the user and the AI assistant (you).',
  )
  // The model sees its own native tool calls here, not the truncated transcript
  // tags the cold path rewrites the history into.
  .replace(TRANSCRIPT_TAGS_RULE, '')}
${
  hasPreservedUserMessage
    ? `
The latest user message will be repeated verbatim after your snapshot, so record it only briefly as the active request.
`
    : ''
}${keptTailNote({ keptRecentMessageCount, keptTailStart })}
Output only the snapshot, in the format and language the instructions specify.`;
=======
Output ONLY the structured summary following the format specified. No additional commentary or meta-discussion.`;

export * from './history';
>>>>>>> origin/main
