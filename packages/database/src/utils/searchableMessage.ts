import type { AnyColumn, SQLWrapper } from 'drizzle-orm';
import { and, isNull, ne, notInArray, or, sql } from 'drizzle-orm';

import { messages, topics } from '../schemas';
import { SEARCHABLE_TEXT_SQL_PATTERN } from './searchableText';

/**
 * Internal system background topics (self-iteration nightly reviews, onboarding
 * metadata carriers) that never hold user-facing chat history. Both the topics
 * themselves and all of their messages are excluded from product search.
 */
export const HIDDEN_SYSTEM_TOPIC_TRIGGERS = ['agent_signal', 'onboarding'] as const;

/**
 * Topic triggers whose `user` turns are written by the system (task runs, cron
 * jobs, evals, goal supervision, acceptance verifiers, background signals), not
 * typed by a person. For work-producing triggers, assistant turns stay searchable.
 * Doc-anchored chat (`document`) is human input and is deliberately absent.
 */
export const AUTOMATED_PROMPT_TOPIC_TRIGGERS = [
  'agent_signal',
  'cron',
  'eval',
  'goal_supervision',
  'onboarding',
  'task',
  'task_manager',
  'verify',
] as const;

export const searchableMessageText = (content: SQLWrapper, summary: SQLWrapper) =>
  or(
    sql`coalesce(${content} ~ ${sql.raw(SEARCHABLE_TEXT_SQL_PATTERN)}, false)`,
    sql`coalesce(${summary} ~ ${sql.raw(SEARCHABLE_TEXT_SQL_PATTERN)}, false)`,
  )!;

/** Shared source eligibility for message search, candidates, and ES projection. */
export const searchableMessage = () =>
  and(ne(messages.role, 'tool'), searchableMessageText(messages.content, messages.summary))!;

/** Exclude internal background topics that never represent user-facing chat history. */
export const notHiddenSystemTopic = (triggerColumn: SQLWrapper = topics.trigger) =>
  or(isNull(triggerColumn), notInArray(triggerColumn, [...HIDDEN_SYSTEM_TOPIC_TRIGGERS]))!;

/**
 * Exclude system-authored `user` prompts belonging to automated topics.
 * Requires `topics` to be left-joined on the query so topic-less messages pass through.
 */
export const notAutomatedPromptMessage = (roleColumn: SQLWrapper = messages.role) =>
  or(
    ne(roleColumn, 'user'),
    // Legacy acceptance verifier prompts ("Check to verify ...") ran without a
    // trigger but always under a task (`metadata.taskId`). Use COALESCE instead
    // of `->> ... IS NULL`, which crashes the planner under pg_search.
    and(isNull(topics.trigger), sql`COALESCE(${topics.metadata} ->> 'taskId', '') = ''`),
    notInArray(topics.trigger, [...AUTOMATED_PROMPT_TOPIC_TRIGGERS]),
  )!;

/**
 * Twin of {@link notHiddenSystemTopic} for message-table scans without a
 * `topics` join so filters run before candidate `.limit()` cutoffs.
 * Topic-less messages are kept.
 */
export const notHiddenSystemTopicRef = (topicIdColumn: AnyColumn = messages.topicId) =>
  sql`NOT EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND ${sql.raw('"topics"."trigger"')} IN (${sql.join(
    HIDDEN_SYSTEM_TOPIC_TRIGGERS.map((trigger) => sql`${trigger}`),
    sql`, `,
  )}))`;

/**
 * Twin of {@link notAutomatedPromptMessage} for message-table scans without
 * a `topics` join so automated prompts cannot crowd out real messages before
 * candidate `.limit()` cutoffs. Assistant turns and topic-less messages pass.
 */
export const notAutomatedPromptMessageRef = (
  roleColumn: AnyColumn = messages.role,
  topicIdColumn: AnyColumn = messages.topicId,
) =>
  sql`(${roleColumn} <> 'user' OR NOT EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND (${sql.raw('"topics"."trigger"')} IN (${sql.join(
    AUTOMATED_PROMPT_TOPIC_TRIGGERS.map((trigger) => sql`${trigger}`),
    sql`, `,
  )}) OR (${sql.raw('"topics"."trigger"')} IS NULL AND COALESCE(${sql.raw('"topics"."metadata"')} ->> 'taskId', '') <> ''))))`;
