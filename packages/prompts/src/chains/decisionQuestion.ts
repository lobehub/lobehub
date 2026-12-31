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

/**
 * How to report to a person so they can act on it where they read it: the report and what waits for
 * them are one card (`report` of `lobe-channel.requestDecisions` / `lh channel decide`).
 */
export const DECISION_REPORT_RULES = [
  'A report that leaves something to the person (a daily report, a patrol round, a review of several Threads) is one card, not a drawn card plus questions: pass `report` with `summary` (the state of things in a sentence or two), up to four `stats` ({ label, value, tone? }), and `later` ({ title, items: [{ title, url? | threadId?, channelId? }] }) for what can wait. `items` holds only what is stuck without them, the most urgent first, five at most; it may be empty.',
  'Read each source again right before you post, so nothing they already did or answered is asked once more.',
  'Give an item that comes from a Thread its `source` ({ threadId, channelId? }): their answer is posted there and wakes the Agent that waits there, the card then follows that work by itself, and you are not woken for it.',
  'What only the person can do, away from the app (submit a form, activate a service, pay), is a `decide` item with `todo` ({ url, label: what the link does, receipt?: what to bring back, e.g. "Request ID" }) and one resolve action that says it is done ("Submitted"). Never hand it to an Agent and never ask them for a password or a key as the receipt.',
  'Give a recurring report the same `report.key` each time (e.g. "daily"): the new card closes what the last one left open, so put again whatever still waits, with how long it has waited in `short`.',
] as const;

/** Told to a scheduled Task's run whose results post to a Channel, besides how its answer gets there. */
export const TASK_REPORT_CARD_INSTRUCTION = [
  'When the result leaves something to the person whose Task this is and you can run the `lh` CLI, report it with one card they can act on instead: `lh channel decide --file <items.json>` (the JSON is `{ "report": {...}, "items": [{ "kind": "decide", "title", "short"?, "summary"?, "suggestion"?, "recommendedAction"?, "actions"?: [{ "key", "label", "type"?: "resolve" | "comment" }], "source"?, "todo"? }] }`). It is posted right away where this Task posts its results, so then answer exactly NO_REPLY; if the command fails, answer with the report as usual.',
  ...DECISION_REPORT_RULES.map((rule) => `- ${rule}`),
].join('\n');

/** How an Agent takes the answer: people often say it in a sentence instead of picking a button. */
export const DECISION_ANSWER_RULE =
  'Often the answer is a sentence they typed or spoke, alone or along with a picked action. It is the answer, not a side note: do what it says. Where it differs from the picked action or from your advice, their words win. Do not put the same question to them again; ask back only when the sentence leaves open something you cannot settle yourself.';
