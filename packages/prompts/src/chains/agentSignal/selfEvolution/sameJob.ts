/**
 * Decides whether other conversations did the same kind of job as the current one, so only work
 * the agent really repeats is offered or saved as a skill.
 *
 * Tool names cannot answer this: agents do unrelated work with the same few general tools
 * (`runCommand`, `readMessages`, `exportFile`). On 48 labelled pairs, matching tool sets accepted
 * 23 of 32 unrelated pairs; this question accepted none at p >= 0.6 (Jev 1.16) and missed 2 of 16.
 *
 * One boolean per candidate, asked in one call: the answers are independent, and any number of
 * them may be true.
 */
export const SELF_EVOLUTION_SAME_JOB_PROMPT_VERSION = 'v1';

const SAME_JOB_CRITERIA = {
  false:
    '交付的东西不同，或只是话题、行业、工具相同；提问、闲聊、修改设置、对同一对象做另一道工序都不算。',
  true: '要交付的东西是同一类，做法也基本一样，只是具体对象或数值不同（另一个商品、另一张单据、另一天）。',
};

const sameJobInstructions = (key: string) =>
  `会话 ${key} 和「当前会话」是不是在做同一种活？同一种活的意思是：把这次的做法写成一份操作说明，下次换掉商品、单号、日期、数量这些具体值，就能照着完成另一次。`;

/** What the model sees of one conversation. */
export interface SelfEvolutionJobBrief {
  /** The user's opening request; empty when it was an image or a forwarded message. */
  request: string;
  title: string;
  /** Tool keys, most used first. */
  tools: string[];
}

const renderJob = (label: string, job: SelfEvolutionJobBrief) =>
  [
    label,
    `标题：${job.title || '（无）'}`,
    `用户的要求：${job.request || '（无文字）'}`,
    `用到的工具：${job.tools.join(', ')}`,
  ].join('\n');

/**
 * Builds the decision-model call comparing one conversation with several others.
 *
 * Returns:
 * - `keys`, the question key of each candidate, in input order
 * - `questions`, one boolean per candidate
 * - `state`, the conversations as the model reads them
 */
export const chainSelfEvolutionSameJobDecision = (input: {
  candidates: SelfEvolutionJobBrief[];
  current: SelfEvolutionJobBrief;
}) => {
  const keys = input.candidates.map((_, index) => `C${index + 1}`);

  return {
    keys,
    questions: Object.fromEntries(
      keys.map((key) => [
        key,
        {
          criteria: SAME_JOB_CRITERIA,
          instructions: sameJobInstructions(key),
          type: 'boolean' as const,
        },
      ]),
    ),
    state: [
      renderJob('当前会话', input.current),
      ...input.candidates.map((job, index) => renderJob(`会话 ${keys[index]}`, job)),
    ].join('\n\n'),
  };
};
