/**
 * How to put a decision to a person so they can settle it from the card alone, shared by every tool
 * that asks one (`lobe-channel.requestDecisions` and `lh channel decide`, `createBrief`).
 */
export const DECISION_QUESTION_RULES = [
  'Ask only what is theirs to settle: a matter of taste, a real risk, or something that cannot be undone. A small step you may take yourself is not a question: take it and say so. Never put a bundle to approve ("merge these 13"); they cannot judge it.',
  'One question about one thing each. The title is that question, answerable as it stands, in plain words and in their language, about what changes for them ("Replies cut off midway start over; ship the fix?"). Keep PR numbers, branch names and jargon out of the title, summary and points; they belong in refs.',
  'points always say what happens if they decline ("If not") and the risk ("Risk"), one sentence each, only from what you checked. Your advice and its reason go in suggestion, not in points.',
  'When the answer is a choice between two ways, give one resolve action per way, labelled with the way itself, each with a note of what it means and, when it matters, points for what you do next.',
  'When you can draw a card and a before and after, progress or figures explain it better than words, add one as a picture; the words must still hold without it.',
] as const;
