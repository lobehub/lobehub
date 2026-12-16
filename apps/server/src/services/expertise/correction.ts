/**
 * Rule-based correction detection for topic ingestion.
 *
 * The ingestion model is asked to label each observation `pass` or `violation`, and in practice it
 * labels the user's own correction of the previous delivery a `pass` — replaying four real
 * corrections through the production chain produced 0 violations out of 8 observations. Every
 * downstream signal (violation counts, trends, retirement) is built on that label, so whether a
 * user message is a correction is decided here, by rules, and the model's label is overridden.
 *
 * Deliberately conservative: a missed correction leaves the model's label in place, which is the
 * state before this file existed; a false one turns a real pass into a violation. When in doubt,
 * it is not a correction.
 */

export interface CorrectionMessage {
  content: string | null;
  /** The turn failed at the provider or tool layer (message error, plugin error, tool result false). */
  failed?: boolean;
  id: string;
  role: string;
}

export interface CorrectionUnit {
  /** The delivery it corrects, or the reply to it, failed at the provider or tool layer. */
  failed: boolean;
  messageId: string;
  signals: string[];
}

export interface CorrectionAnalysis {
  corrections: Map<string, CorrectionUnit>;
  /** Every message of a turn a failed correction belongs to: nothing in it may become a lesson. */
  gatedMessageIds: Set<string>;
}

/** Questions that contain a negation word but ask rather than correct ("对不对", "行不行"). */
const QUESTION_FORMS =
  /对不对|行不行|是不是|可不可以|能不能|好不好|要不要|有没有|如果不行|不行的话|实在不行|没用过|没有用过/g;

/** One of these alone marks a correction. */
const STRONG_PATTERNS: [string, RegExp][] = [
  ['不对', /不对(?![称外])/],
  ['错了', /错了|搞错|弄错|理解错|写错|算错|看错/],
  ['不是', /不是(?:我要|我想|这个意思|这样|这个|你说的)/],
  ['片面', /太片面|片面了/],
  ['不行', /不行/],
  ['不符合', /不符合|不满足要求|不准确|不正确/],
  ['跑偏', /跑偏|偏题|答非所问|没理解/],
  ['没用', /没用|没有用/],
  ['重做', /重做|重写一遍|推翻/],
  ['wrong', /\b(?:wrong|incorrect|not what i (?:asked|wanted|meant))\b/i],
  ['not right', /\b(?:that's|that is|this is|it's) not (?:right|correct|it)\b/i],
];

/**
 * Error words the user says are gone ("现在不会算错了", "no longer wrong"): an acceptance, not a
 * correction, so they are removed before the strong patterns are read.
 */
const NEGATED_ERRORS = [
  /(?:不会|不再|没有|没|别再?|不要|避免|防止|已经不)再?(?:搞错|弄错|理解错|写错|算错|看错|错了|出错|跑偏|偏题)/g,
  /(?:不再|没有|没)(?:不对|不行|不准确|不正确|不符合)/g,
  /\b(?:no longer|not|never|isn't|aren't|wasn't|nothing(?: is)?)\s+(?:\w+\s+)?(?:wrong|incorrect)\b/gi,
];

/**
 * Directive negations that only count when they point at something quoted from the delivery
 * ("「X」不要这样"). Descriptive ones like 没有 are left out: "现在没有「报错」了" is an acceptance.
 */
const QUOTED_NEGATION = /不要|别|不是|不该|不应该|不能|don't|do not|should not|shouldn't/i;
/** Text quoted back from the delivery: a bracketed quote, or a Markdown `>` line. */
const QUOTED_SPANS = /「[^」]+」|“[^”]+”|"[^"]+"|『[^』]+』|^\s*>.*$/gm;

/** Two distinct ones of these mark a correction. */
const MEDIUM_PATTERNS: [string, RegExp][] = [
  ['重新', /重新|再来|再改|再做/],
  ['改成', /改成|改为|换成|换为|调成|改一下/],
  ['应该是', /应该是|应该用|应该按|其实是|而不是/],
  ['我要的是', /我(?:要|说|想要)的是/],
  ['还是', /还是(?:不|没|有问题)/],
  [
    'number',
    /\d+(?:\.\d+)?\s*(?:px|pt|cm|mm|元|块|%|％|字|张|个|天|小时|分钟|秒|k|w|万|岁|次|条)/i,
  ],
  ['instead', /\b(?:instead|should be|change (?:it )?to|redo|again)\b/i],
];

/**
 * Whether one user message, read on its own, corrects the delivery before it.
 * `precedingTurnFailed` counts as a strong signal: speaking again after a failed turn is a reaction
 * to that failure whatever the words are.
 */
export const detectCorrection = (
  text: string | null,
  precedingTurnFailed = false,
): { isCorrection: boolean; signals: string[] } => {
  const normalized = (text ?? '').replaceAll(QUESTION_FORMS, ' ');
  // Only the user's own words count. Quoted text is what the delivery (or an error message)
  // said, so "incorrect password" inside quotes is not the user calling the work incorrect.
  const unquoted = normalized.replaceAll(QUOTED_SPANS, ' ');
  const own = NEGATED_ERRORS.reduce((rest, pattern) => rest.replaceAll(pattern, ' '), unquoted);

  const strong = STRONG_PATTERNS.filter(([, pattern]) => pattern.test(own)).map(([name]) => name);
  if (unquoted !== normalized && QUOTED_NEGATION.test(own)) {
    strong.push('quoted-negation');
  }
  if (precedingTurnFailed) strong.push('turn-failed');

  const medium = MEDIUM_PATTERNS.filter(([, pattern]) => pattern.test(own)).map(([name]) => name);

  return {
    isCorrection: strong.length >= 1 || medium.length >= 2,
    signals: [...strong, ...medium],
  };
};

/**
 * Finds the correction units of a topic, oldest first.
 *
 * A turn is everything an assistant produced between two user messages. A user message is a
 * candidate only once something has been delivered to it; the turn before it is what it corrects
 * and the turn after it is the attempt to fix it — a provider or tool failure in either means the
 * complaint may well be about the platform, not the work, so the whole span is gated.
 */
export const analyzeCorrections = (messages: CorrectionMessage[]): CorrectionAnalysis => {
  const turns: { messages: CorrectionMessage[]; user?: CorrectionMessage }[] = [{ messages: [] }];
  for (const message of messages) {
    if (message.role === 'user') turns.push({ messages: [], user: message });
    else turns.at(-1)!.messages.push(message);
  }

  const corrections = new Map<string, CorrectionUnit>();
  const gatedMessageIds = new Set<string>();

  for (let index = 1; index < turns.length; index++) {
    const user = turns[index].user!;
    const delivered = turns[index - 1].messages;
    if (delivered.length === 0) continue;

    const before = delivered.some((message) => message.failed);
    const after = turns[index].messages.some((message) => message.failed);
    const { isCorrection, signals } = detectCorrection(user.content, before);
    if (!isCorrection) continue;

    const failed = before || after;
    corrections.set(user.id, { failed, messageId: user.id, signals });
    if (failed) {
      gatedMessageIds.add(user.id);
      for (const message of [...delivered, ...turns[index].messages]) {
        gatedMessageIds.add(message.id);
      }
    }
  }

  return { corrections, gatedMessageIds };
};

export interface GateableObservation {
  outcome: 'pass' | 'violation';
  sourceMessageId?: string;
}

export interface CorrectionGateResult<T> {
  /** Observations dropped because they rest on a failed turn. */
  dropped: number;
  /** Correction units whose turn failed: recorded as incidents instead of standards. */
  incidents: CorrectionUnit[];
  observations: (T & { correctionKey?: string })[];
  /** Observations whose `pass` was overridden to `violation`. */
  overridden: number;
}

/**
 * Applies the correction analysis to the model's observations.
 *
 * - Resting on a failed turn: dropped. A platform failure must not be learned as the user's fault.
 * - Resting on a correction: forced to `violation`, and keyed by that correction so the persist
 *   step can cap it at one new standard.
 * - Resting on no message, in a topic with a failed correction: a violation is dropped, because
 *   it cannot be told apart from one about the failed turn; a pass is kept.
 */
export const applyCorrectionGate = <T extends GateableObservation>(
  observations: T[],
  analysis: CorrectionAnalysis,
): CorrectionGateResult<T> => {
  const incidents = [...analysis.corrections.values()].filter((unit) => unit.failed);
  let dropped = 0;
  let overridden = 0;
  const kept: (T & { correctionKey?: string })[] = [];

  for (const observation of observations) {
    const source = observation.sourceMessageId;
    if (source && analysis.gatedMessageIds.has(source)) {
      dropped += 1;
      continue;
    }
    if (!source && incidents.length > 0 && observation.outcome === 'violation') {
      dropped += 1;
      continue;
    }
    const correction = source ? analysis.corrections.get(source) : undefined;
    if (correction) {
      if (observation.outcome !== 'violation') overridden += 1;
      kept.push({ ...observation, correctionKey: correction.messageId, outcome: 'violation' });
      continue;
    }
    kept.push(observation);
  }

  return { dropped, incidents, observations: kept, overridden };
};
