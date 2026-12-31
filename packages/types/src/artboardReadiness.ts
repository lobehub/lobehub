import type { ArtboardContent } from './artboard';

export type ArtboardFinalizeIssue =
  | { code: 'empty_journey' }
  | { code: 'entry_count'; entryBoardIds: string[] }
  | { boardId: string; code: 'missing_check' }
  | { code: 'multiple_journeys' }
  | { code: 'no_journey' }
  | { code: 'open_question'; commentId: string }
  | { code: 'open_round'; roundId: string }
  | { boardId: string; code: 'unreachable' };

export const artboardJourneyOf = (content: ArtboardContent) => {
  const groups = content.groups.filter((g) => g.kind === 'journey');
  if (groups.length !== 1) return { group: undefined, groups };
  const group = groups[0];
  const boards = content.boards.filter((b) => b.groupId === group.id);
  const boardIds = new Set(boards.map((b) => b.id));
  const edges = content.edges.filter((e) => boardIds.has(e.from) && boardIds.has(e.to));
  return { boards, edges, group, groups };
};

export const checkFinalizeReadiness = (content: ArtboardContent): ArtboardFinalizeIssue[] => {
  const issues: ArtboardFinalizeIssue[] = [
    ...content.rounds
      .filter((round) => round.status === 'open')
      .map((round) => ({ code: 'open_round' as const, roundId: round.id })),
    ...content.questions.map((question) => ({
      code: 'open_question' as const,
      commentId: question.id,
    })),
  ];
  const journey = artboardJourneyOf(content);

  if (!journey.group) {
    issues.unshift({ code: journey.groups.length ? 'multiple_journeys' : 'no_journey' });
    return issues;
  }
  const { boards, edges } = journey;
  if (!boards.length) {
    issues.unshift({ code: 'empty_journey' });
    return issues;
  }

  const journeyIssues: ArtboardFinalizeIssue[] = [];
  for (const board of boards)
    if (board.type !== 'decision' && !board.expected?.trim())
      journeyIssues.push({ boardId: board.id, code: 'missing_check' });

  const targets = new Set(edges.map((e) => e.to));
  const entries = boards.filter((b) => !targets.has(b.id));
  if (entries.length !== 1 || entries[0].type === 'decision') {
    journeyIssues.push({ code: 'entry_count', entryBoardIds: entries.map((b) => b.id) });
  } else {
    const reached = new Set([entries[0].id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const edge of edges)
        if (reached.has(edge.from) && !reached.has(edge.to)) {
          reached.add(edge.to);
          grew = true;
        }
    }
    for (const board of boards)
      if (!reached.has(board.id)) journeyIssues.push({ boardId: board.id, code: 'unreachable' });
  }

  return [...journeyIssues, ...issues];
};

export type ArtboardCheckStatus = 'clean' | 'issues' | 'waiting';

/**
 * What the agent learns before it hands an artboard over, the way `adeck check` sorts it: errors
 * it must fix, warnings that are advice, and what waits for the user. Writes are never refused for
 * these: a journey is built over several writes and is incomplete in between.
 */
export interface ArtboardCheckReport {
  errors: ArtboardFinalizeIssue[];
  pending: ArtboardFinalizeIssue[];
  status: ArtboardCheckStatus;
  warnings: ArtboardFinalizeIssue[];
}

type IssueCode = ArtboardFinalizeIssue['code'];

const WAITING_ON_USER = new Set<IssueCode>(['open_question', 'open_round']);
// A report, comparison or gallery has no journey, and is never finalized.
const ADVISORY = new Set<IssueCode>(['no_journey']);

const checkStatus = (
  errors: ArtboardFinalizeIssue[],
  pending: ArtboardFinalizeIssue[],
): ArtboardCheckStatus => {
  if (errors.length) return 'issues';
  if (pending.length) return 'waiting';
  return 'clean';
};

export const checkArtboard = (content: ArtboardContent): ArtboardCheckReport => {
  const issues = checkFinalizeReadiness(content);
  // A question the user has answered waits for the agent's reply, which closes it.
  const answered = new Set(content.questions.filter((q) => q.answered).map((q) => q.id));
  const waitsOnUser = (i: ArtboardFinalizeIssue) =>
    WAITING_ON_USER.has(i.code) && !(i.code === 'open_question' && answered.has(i.commentId));
  const errors = issues.filter((i) => !waitsOnUser(i) && !ADVISORY.has(i.code));
  const pending = issues.filter(waitsOnUser);
  const warnings = issues.filter((i) => ADVISORY.has(i.code));
  return { errors, pending, status: checkStatus(errors, pending), warnings };
};

const QUOTE_MAX = 60;

const quoted = (text: string) =>
  JSON.stringify(text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1)}…` : text);

const describeIssue = (content: ArtboardContent, issue: ArtboardFinalizeIssue) => {
  const boardName = (id: string) => {
    const board = content.boards.find((b) => b.id === id);
    return board ? `${id} ${quoted(board.title)}` : id;
  };
  switch (issue.code) {
    case 'empty_journey': {
      return 'the journey group has no boards';
    }
    case 'entry_count': {
      const [first] = issue.entryBoardIds;
      if (!first)
        return 'the journey has no starting screen: every journey board has an edge pointing to it, and exactly one must have none';
      if (issue.entryBoardIds.length === 1)
        return `the journey starts at decision board ${boardName(first)}: it must start at a screen`;
      return `the journey has ${issue.entryBoardIds.length} starting screens (${issue.entryBoardIds.map(boardName).join(', ')}): exactly one journey board may have no edge pointing to it, and every other one must be reached from it`;
    }
    case 'missing_check': {
      return `journey board ${boardName(issue.boardId)} has no acceptance check: set its expected result`;
    }
    case 'multiple_journeys': {
      return 'the artboard has more than one journey group: keep exactly one';
    }
    case 'no_journey': {
      return 'the artboard has no journey group, so it cannot be finalized (a report, comparison or gallery needs none)';
    }
    case 'open_question': {
      const question = content.questions.find((q) => q.id === issue.commentId);
      const name = `${issue.commentId}${question ? ` ${quoted(question.content)}` : ''}`;
      return question?.answered
        ? `the user answered your question ${name}: reply in it to use the answer, which closes it`
        : `your question ${name} waits for the user's answer`;
    }
    case 'open_round': {
      const round = content.rounds.find((r) => r.id === issue.roundId);
      return `round ${issue.roundId}${round ? ` ${quoted(round.title)}` : ''} is open until the user submits it`;
    }
    case 'unreachable': {
      return `journey board ${boardName(issue.boardId)} cannot be reached from the starting screen`;
    }
  }
};

/** The check as text lines for a tool result or the CLI: a summary, then one line per finding. */
export const formatArtboardCheck = (content: ArtboardContent, report: ArtboardCheckReport) => [
  `check: ${report.status} · ${report.errors.length} errors · ${report.warnings.length} warnings · ${report.pending.length} waiting on the user`,
  ...report.errors.map((issue) => `- error: ${describeIssue(content, issue)}`),
  ...report.warnings.map((issue) => `- warning: ${describeIssue(content, issue)}`),
  ...report.pending.map((issue) => `- waiting: ${describeIssue(content, issue)}`),
];
