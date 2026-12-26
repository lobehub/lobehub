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
  /** The delivery it corrects ended in a provider or tool failure. */
  failed: boolean;
  messageId: string;
  signals: string[];
}

export interface CorrectionAnalysis {
  corrections: Map<string, CorrectionUnit>;
  /**
   * Turns that ended in a failure, each named by its first message: what the platform failed to
   * do, not something the user or the agent got wrong.
   */
  failedTurns: string[];
  /** Every message of a failed turn and the user's reaction to it: none may become a lesson. */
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
const QUOTED_SPANS =
  /<referenced_message\b[^>]*>[\s\S]*?<\/referenced_message>|「[^」]+」|“[^”]+”|"[^"]+"|『[^』]+』|^\s*>.*$/gm;
/**
 * Envelope a bot channel wraps around what the user typed (who said it), stripped before reading:
 * its quoted attribute values would otherwise read as the user quoting the delivery.
 */
const ENVELOPE_TAGS = /<speaker\b[^>]*\/>/g;

/** Two distinct ones of these mark a correction. */
const MEDIUM_PATTERNS: [string, RegExp][] = [
  ['重新', /重新|再来|再改|再做/],
  ['改成', /改成|改为|换成|换为|调成|改一下/],
  ['应该是', /应该是|应该用|应该按|其实是|而不是/],
  ['我要的是', /我(?:要|说|想要)的是/],
  ['还是', /还是(?:不|没|有问题)/],
  // "间距对了，但是页边距…": keeping one part and turning the other is how a precise correction
  // usually reads, with no negation word at all.
  ['但是', /但是|不过|可是|但(?=不|没|要|可以|得)/],
  ['太', /不用那么|没必要那么|太(?:远|近|大|小|多|少|长|短|宽|窄|密|稀|花|素|亮|暗|满|空)/],
  [
    'number',
    /\d+(?:\.\d+)?\s*(?:px|pt|cm|mm|元|块|%|％|字|张|个|天|小时|分钟|秒|k|w|万|岁|次|条)/i,
  ],
  ['instead', /\b(?:instead|should be|change (?:it )?to|redo|again)\b/i],
];

/**
 * Whether one user message, read on its own, corrects the delivery before it. Speaking again after
 * a failed turn is not a signal: "干得不错" after a turn that recovered from a tool error is praise.
 */
export const detectCorrection = (
  text: string | null,
): { isCorrection: boolean; signals: string[] } => {
  const normalized = (text ?? '').replaceAll(ENVELOPE_TAGS, ' ').replaceAll(QUESTION_FORMS, ' ');
  // Only the user's own words count. Quoted text is what the delivery (or an error message)
  // said, so "incorrect password" inside quotes is not the user calling the work incorrect.
  const unquoted = normalized.replaceAll(QUOTED_SPANS, ' ');
  const own = NEGATED_ERRORS.reduce((rest, pattern) => rest.replaceAll(pattern, ' '), unquoted);

  const strong = STRONG_PATTERNS.filter(([, pattern]) => pattern.test(own)).map(([name]) => name);
  if (unquoted !== normalized && QUOTED_NEGATION.test(own)) {
    strong.push('quoted-negation');
  }

  const medium = MEDIUM_PATTERNS.filter(([, pattern]) => pattern.test(own)).map(([name]) => name);

  return {
    isCorrection: strong.length >= 1 || medium.length >= 2,
    signals: [...strong, ...medium],
  };
};

/**
 * Whether a turn ended in failure rather than merely passing through one.
 *
 * Agents retry: a long turn routinely hits a missing file or a bad flag and then succeeds, and the
 * delivery the user reacts to is the successful one. So only the outcome counts — the last tool
 * result failed, or the turn's last message carries a provider error. Counting any failure in the
 * turn dropped 63 of 65 messages of one real topic and 125 of 171 of another.
 */
const turnFailed = (messages: CorrectionMessage[]) => {
  const tools = messages.filter((message) => message.role === 'tool');
  return Boolean(tools.at(-1)?.failed || messages.at(-1)?.failed);
};

/**
 * Finds the correction units and the failed turns of a topic, oldest first.
 *
 * A turn is everything an assistant produced between two user messages. A user message is a
 * candidate only once something has been delivered to it, and the turn before it is what it
 * corrects. A failed turn is gated together with the user's reaction to it, whether or not that
 * reaction reads as a correction: "再试试看" after a blocked image call is about the platform.
 * A failure in the turn that follows a correction does not reach back: the standard the user
 * stated still stands even when the retry hit a broken tool.
 */
export const analyzeCorrections = (messages: CorrectionMessage[]): CorrectionAnalysis => {
  const turns: { messages: CorrectionMessage[]; user?: CorrectionMessage }[] = [{ messages: [] }];
  for (const message of messages) {
    if (message.role === 'user') turns.push({ messages: [], user: message });
    else turns.at(-1)!.messages.push(message);
  }

  const corrections = new Map<string, CorrectionUnit>();
  const failedTurns: string[] = [];
  const gatedMessageIds = new Set<string>();

  for (const [index, turn] of turns.entries()) {
    if (turn.messages.length === 0 || !turnFailed(turn.messages)) continue;
    failedTurns.push(turn.messages[0].id);
    for (const message of turn.messages) gatedMessageIds.add(message.id);
    const reaction = turns[index + 1]?.user;
    if (reaction) gatedMessageIds.add(reaction.id);
  }

  for (let index = 1; index < turns.length; index++) {
    const user = turns[index].user!;
    const delivered = turns[index - 1].messages;
    if (delivered.length === 0) continue;

    const { isCorrection, signals } = detectCorrection(user.content);
    if (!isCorrection) continue;
    corrections.set(user.id, { failed: turnFailed(delivered), messageId: user.id, signals });
  }

  return { corrections, failedTurns, gatedMessageIds };
};

export interface GateableObservation {
  outcome: 'pass' | 'violation';
  sourceMessageId?: string;
}

export interface CorrectionGateResult<T> {
  /** Observations dropped because they rest on a failed turn. */
  dropped: number;
  /** Failed turns, by first message: recorded as incidents instead of standards. */
  incidents: string[];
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
 * - Resting on no message, in a topic with a failed turn: a violation is dropped, because
 *   it cannot be told apart from one about the failed turn; a pass is kept.
 */
export const applyCorrectionGate = <T extends GateableObservation>(
  observations: T[],
  analysis: CorrectionAnalysis,
): CorrectionGateResult<T> => {
  const incidents = analysis.failedTurns;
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
