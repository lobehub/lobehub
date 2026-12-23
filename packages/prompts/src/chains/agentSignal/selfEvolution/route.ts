/**
 * One routing decision for the unified self-evolution pipeline: given one thing worth learning,
 * which asset should hold it next time.
 *
 * Asked of a decision model as a single `choice`, not one boolean per asset: per-asset booleans
 * crowd together (a plain fact about the user scored 0.74 on "is this a standard?") while the
 * choice spreads its probability, which is what a confidence threshold needs.
 *
 * Each criterion is written as a test plus what it excludes. With one-line criteria, `memory`
 * swallowed standards, reference data and one-off instructions alike (11 of 60 misrouted on the
 * labelled set); with these, 2 of 116 across the labelled, boundary and real-message sets.
 */
export const SELF_EVOLUTION_ROUTE_PROMPT_VERSION = 'v1';

export const SELF_EVOLUTION_ROUTE_TARGETS = [
  'memory',
  'system_role',
  'expertise',
  'skill',
  'knowledge',
  'none',
] as const;
export type SelfEvolutionRouteTarget = (typeof SELF_EVOLUTION_ROUTE_TARGETS)[number];

const ROUTE_CRITERIA: Record<SelfEvolutionRouteTarget, string> = {
  expertise:
    '评判一类交付物好坏的标准或口径，常常是对上一次交付的纠正（“…对了，但是…”“不能…”“要…”），规定结果应该是什么样。换一个人做同类交付也该遵守。不包括操作步骤和纯数据。',
  knowledge:
    '业务参考数据：价格、尺寸、编码规则、店铺/工厂名单、放假日期、联系人。只供以后查询，本身不规定怎么做。',
  memory:
    '只关于说话者本人的事实：身份、所在城市、团队成员、个人日程、个人沟通偏好。去掉“这个用户”就没有意义，换一个助手也同样适用。不包括：对工作成果的要求、业务数据、对这个助手的指令。',
  none: '只对这一次有效的内容：这次先做哪个、单据号、寒暄感谢、提问、一次性的提醒，以及平台或工具的故障报错。',
  skill: '完成某类任务的具体操作步骤、命令、脚本或工具参数，照着做就能复现。',
  system_role:
    '用户给这个助手本身下的长期指令：它的名字和身份、职责范围、什么该做什么不该做、在什么情况下回复、定期要做的例行任务。主语是“你（这个助手）”，以后每次都有效。',
};

const ROUTE_INSTRUCTIONS =
  '这是从一段对话里提取出的一条可能值得记住的内容。判断它下次应该以哪种形式生效。先看它排除了什么，再选。';

export interface SelfEvolutionRouteInput {
  /** The candidate itself: a user message, or a distilled observation's statement and reason. */
  text: string;
}

/**
 * Builds the decision-model call that routes one learning candidate to an asset.
 *
 * Returns:
 * - `questions.target`, a choice over {@link SELF_EVOLUTION_ROUTE_TARGETS}
 * - `state`, the candidate as the model reads it
 */
export const chainSelfEvolutionRouteDecision = ({ text }: SelfEvolutionRouteInput) => ({
  questions: {
    target: {
      criteria: ROUTE_CRITERIA,
      instructions: ROUTE_INSTRUCTIONS,
      type: 'choice' as const,
    },
  },
  state: `对话中出现的内容：${text.trim()}`,
});
