/**
 * How to put a decision to a person so they can settle it from the card alone, shared by every tool
 * that asks one (`lobe-channel.requestDecisions` and `lh channel decide`, `createBrief`).
 */
export const DECISION_QUESTION_RULES = [
  'Sort what you found first. (a) What you may do yourself: do it and say so. (b) What needs their yes but no judgement, such as merging small changes that passed every check: never a question, neither together ("merge these 10?") nor one by one; name it in your lead-in and leave it for one last confirmation. (c) What turns on their taste, carries a real risk or cannot be undone: only this is a question, usually a handful at most.',
  'One question about one thing each.',
  'Title: what changes for them, then the question, in plain words and in their language. Write "Replies cut off midway start over. Ship the fix?", not "Merge #123: keep partial replies". PR and issue numbers, branch names and jargon go only in refs, never in the title, summary, points, suggestion or button labels; tell two options apart by whose they are or what they do ("Keep yours").',
  'points: always one line for what stays wrong if nothing is done (label "If not") and one for the risk (label "Risk"), both labels translated into their language, one sentence each, only from what you checked. What you will do goes in the actions, your advice and its reason in suggestion.',
  'Every resolve action is something you will do once it is picked. Never add one that only means no or not yet ("Do not merge", "Later", "Leave it for now"): to skip the question they ignore the card. So a yes-or-no question has one resolve action, the yes. The one exception is when you advise against doing it: then not doing it is an answer of its own, and recommendedAction names it.',
  'When you write your own actions, end with one of type comment, so they can answer in their own words everywhere.',
  'A choice between two ways gets one resolve action per way, labelled with the way itself, each with a note of what it means and, when it matters, points for what you do next.',
  'When you can draw a card and a before and after, progress or figures explain it better than words, add one as a picture; the words must still hold without it.',
] as const;

/** How an Agent takes the answer: people often say it in a sentence instead of picking a button. */
export const DECISION_ANSWER_RULE =
  'Often the answer is a sentence they typed or spoke, alone or along with a picked action. It is the answer, not a side note: do what it says. Where it differs from the picked action or from your advice, their words win. Do not put the same question to them again; ask back only when the sentence leaves open something you cannot settle yourself.';
