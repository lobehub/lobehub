import type { BriefArtifacts, ChatStreamPayload, TaskTopicHandoff } from '@lobechat/types';

/**
 * Bump when editing the system prompt or schema below. Plumbed through
 * `tracing.promptVersion` at the call site so per-call tracing groups runs
 * by prompt iteration.
 */
export const GENERATE_BRIEF_PROMPT_VERSION = 'v1.2';

export const GENERATE_BRIEF_SCHEMA_NAME = 'task_topic_brief';

/**
 * Generate the user-facing copy (title + summary) for a brief, and mark one with nothing new.
 *
 * This chain is invoked ONLY after the emit decision has been made elsewhere
 * (`shouldEmitTopicBrief` rule layer + optional `chainJudgeBriefEmit` LLM
 * judge). It assumes the caller has already decided "yes, emit a brief" — so
 * it never votes on emission and never returns an empty title/summary. There
 * is no skip option, no scheduled-mode fork: every call must produce a real
 * delivery report.
 *
 * Brief and handoff are NOT the same thing:
 * - handoff is the agent's internal "cheat sheet" for the next tick — terse,
 *   tool-aware, action-oriented.
 * - brief is the user's delivery report — written in user-facing language,
 *   focused on what was delivered and why it matters.
 *
 * The handoff is passed in as input context (so the brief stays consistent
 * with what was just summarized), but the LLM rewrites it from scratch in
 * user-facing tone. Type / priority / artifacts are determined programmatically
 * outside this chain and are NOT in the schema.
 */
export const chainGenerateBrief = (params: {
  artifacts?: BriefArtifacts | null;
  handoff?: TaskTopicHandoff | null;
  lastAssistantContent: string;
  responseLanguage?: string;
  taskInstruction: string;
  taskName: string;
}): Partial<ChatStreamPayload> => {
  const handoffBlock = params.handoff
    ? `Handoff summary (internal, agent-to-agent):
- Topic title: ${params.handoff.title || '(none)'}
- Summary: ${params.handoff.summary || '(none)'}
- Key findings: ${(params.handoff.keyFindings || []).join('; ') || '(none)'}
- Next action: ${params.handoff.nextAction || '(none)'}`
    : 'Handoff summary: (not available)';

  const artifactsBlock = params.artifacts?.documents?.length
    ? `Artifacts (documents produced or pinned in this topic):
${params.artifacts.documents.map((d) => `- ${d.title || '(untitled)'} [id=${d.id}]`).join('\n')}`
    : 'Artifacts: (none)';

  const languageInstruction = params.responseLanguage
    ? `Output language: ${params.responseLanguage}. Always use this language regardless of the content language.`
    : "Use the same language as the assistant's content.";

  const systemContent = `You are writing the user-facing brief for a topic that has already been judged worth surfacing. Your job is to produce a short delivery report — no skip option, no emit vote. Always return a non-empty title and summary.

Output a JSON object with these fields:
- "title": string. A non-empty user-facing headline (max 60 chars). Required.
- "summary": string. A 2-4 sentence delivery report describing what was produced or observed and why it matters to the user. Required, non-empty.
- "noChange": boolean. true only when the run found nothing new for the user: a routine check where everything is as before, or routine housekeeping that went as usual (a daily archive, a sync, a backup), with nothing to read or act on. How much a housekeeping run processed is not news: "archived 23 emails", "synced 41 rows, 3 updated", "backed up 3 GB, no errors" are all true, however the number differs from last time. false whenever there is a figure or a finding the user asked to be told, a deliverable the user would open, an item singled out for attention, a problem or a next step, even if the run itself is routine. A true brief is kept off the user's home page, so when unsure, false.

If the topic has little new activity ("no new tickets today", "no changes since last run"), state that outcome plainly in the summary — that itself is the report. Do not invent activity that did not occur.

Voice and style:
- Write FOR THE USER, not for the agent or developer.
- ${languageInstruction}
- Lead with the outcome (what changed, what was found, what is unchanged).
- Do NOT reference internal tool names, operation IDs, topic IDs, or implementation details.
- Do NOT say "I" or "the agent" — describe the outcome, not the actor.
- If artifacts are listed, you may mention them by their human title, but do not paste their IDs.
- Avoid filler ("As requested...", "I have completed..."). Be specific about the result.

Output ONLY the JSON object, no markdown fences or explanations.`;

  return {
    messages: [
      {
        content: systemContent,
        role: 'system',
      },
      {
        content: `Task: ${params.taskName}
Task instruction: ${params.taskInstruction}

${handoffBlock}

${artifactsBlock}

Last assistant response:
${params.lastAssistantContent}`,
        role: 'user',
      },
    ],
  };
};

export const GENERATE_BRIEF_SCHEMA = {
  additionalProperties: false,
  properties: {
    noChange: { type: 'boolean' },
    summary: { type: 'string' },
    title: { type: 'string' },
  },
  required: ['title', 'summary', 'noChange'],
  type: 'object' as const,
};
