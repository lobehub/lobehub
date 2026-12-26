import {
  OPERATION_FEEDBACK_ASPECTS,
  OPERATION_FEEDBACK_EMOTIONS,
  OPERATION_FEEDBACK_REACTIONS,
  type OperationFeedbackLabels,
  type OperationFeedbackReaction,
  type OperationFeedbackResult,
} from '@lobechat/types';
import { z } from 'zod';

import type { AgentSignalFeedbackSatisfactionResult } from '../policies/types';

/** The part of the judge model's output that {@link toFeedbackLabels} turns into labels. */
export const FeedbackLabelOutputSchema = z.object({
  also: z.array(z.enum(OPERATION_FEEDBACK_REACTIONS)),
  aspect: z.enum(OPERATION_FEEDBACK_ASPECTS).nullable(),
  emotion: z.enum(OPERATION_FEEDBACK_EMOTIONS),
  reaction: z.enum(OPERATION_FEEDBACK_REACTIONS),
});

/** Stored labels. A dimension this version does not know passes through. */
export const FeedbackLabelsSchema = z
  .object({
    aspect: z.array(z.enum(OPERATION_FEEDBACK_ASPECTS)).optional(),
    emotion: z.array(z.enum(OPERATION_FEEDBACK_EMOTIONS)).optional(),
    reaction: z.array(z.enum(OPERATION_FEEDBACK_REACTIONS)).min(1),
  })
  .catchall(z.array(z.string()));

/** Reactions whose content / format split means something. */
const ASPECT_REACTIONS: OperationFeedbackReaction[] = ['correct', 'instruct', 'set_rule'];
/** These describe the whole message, so they cannot stand beside another reaction. */
const WHOLE_MESSAGE_REACTIONS: OperationFeedbackReaction[] = ['not_user', 'other'];

/** Repository events reach the agent as a user message that starts with this envelope. */
const SYSTEM_EVENT = /^\s*<scmEvent\b/;

const does = (labels: OperationFeedbackLabels, ...reactions: OperationFeedbackReaction[]) =>
  labels.reaction.some((item) => reactions.includes(item));

/** Settles what the model may contradict itself on, and what the message itself decides. */
export const toFeedbackLabels = (
  output: z.infer<typeof FeedbackLabelOutputSchema>,
  message: string,
): OperationFeedbackLabels => {
  if (output.reaction === 'not_user' || SYSTEM_EVENT.test(message)) {
    return { reaction: ['not_user'] };
  }

  const also = output.also.filter((item) => !WHOLE_MESSAGE_REACTIONS.includes(item));
  const labels: OperationFeedbackLabels = {
    emotion: [output.emotion],
    reaction: [...new Set([output.reaction, ...also])],
  };
  if (output.aspect && does(labels, ...ASPECT_REACTIONS)) labels.aspect = [output.aspect];

  return labels;
};

/**
 * Whether the user was satisfied with the turn. Dissatisfaction wins, so a turn counts once.
 *
 * A correction that is only about presentation (reply language, length, layout) is low urgency and
 * is reported on its own, so it does not count as dissatisfaction unless the user is upset or quits.
 *
 * `null` when the message was not the user's: there is nothing to count.
 */
export const toFeedbackResult = (
  labels: OperationFeedbackLabels,
): OperationFeedbackResult | null => {
  const [reaction] = labels.reaction;
  const emotion = labels.emotion?.[0];

  if (reaction === 'not_user') return null;
  if (does(labels, 'give_up') || emotion === 'frustrated') return 'not_satisfied';
  if (does(labels, 'correct')) return labels.aspect?.[0] === 'format' ? 'neutral' : 'not_satisfied';
  if (reaction === 'approve' || emotion === 'positive') return 'satisfied';
  if (reaction === 'follow_up' || reaction === 'other') return 'unstated';
  return 'neutral';
};

/**
 * What memory and skill learning should make of the turn. Differs from {@link toFeedbackResult}
 * where the user is not dissatisfied but still said what to do differently: a preference, a
 * requirement or a format correction. Learning takes `not_satisfied` as "there is something to
 * change".
 */
export const toLearningResult = (
  labels: OperationFeedbackLabels,
): AgentSignalFeedbackSatisfactionResult => {
  const result = toFeedbackResult(labels);
  if (result === 'not_satisfied' || result === 'satisfied') return result;
  return result && does(labels, 'correct', 'set_rule', 'instruct') ? 'not_satisfied' : 'neutral';
};
