import { z } from 'zod';

import type { ArtboardBoardSnapshot, ArtboardSnapshotEntry } from './artboardSnapshot';

export const ARTBOARD_PHASES = ['discuss', 'finalized'] as const;
export type ArtboardPhase = (typeof ARTBOARD_PHASES)[number];

export const ARTBOARD_GROUP_KINDS = ['journey', 'options', 'references', 'other'] as const;
export type ArtboardGroupKind = (typeof ARTBOARD_GROUP_KINDS)[number];

export const ARTBOARD_ROUND_STATUSES = ['open', 'submitted'] as const;
export type ArtboardRoundStatus = (typeof ARTBOARD_ROUND_STATUSES)[number];

export const ARTBOARD_BOARD_TYPES = ['html', 'image', 'video', 'decision'] as const;
export type ArtboardBoardType = (typeof ARTBOARD_BOARD_TYPES)[number];

export const ARTBOARD_DEFAULT_PAGE_NAME = 'Page 1';

// A group's rect is in page coordinates and its top-left is the origin for the boards inside it;
// a board outside any group is in page coordinates.
export interface ArtboardRect {
  h: number;
  w: number;
  x: number;
  y: number;
}

export type ArtboardCommentAnchor =
  // With a board: fractions (0–1) of the board. With a group only: pixels from the group's
  // top-left. With neither: page coordinates.
  | { type: 'canvas'; x: number; y: number }
  // offsetX / offsetY are fractions (0–1) of the hit element's width and height.
  | { nodePath: string; offsetX: number; offsetY: number; type: 'node' };

export interface ArtboardEdgeMetadata {}

export interface ArtboardMetadata {
  /** Screenshots of HTML pages, keyed by artboardSnapshotKey(page path, width). */
  snapshots?: Record<string, ArtboardSnapshotEntry>;
}
export interface ArtboardPageMetadata {}
export interface ArtboardRoundMetadata {
  batchId?: string;
}
export interface ArtboardGroupMetadata {}
export interface ArtboardBoardMetadata {}
export interface ArtboardCommentMetadata {
  anchorSpace?: 'board' | 'group' | 'page';
  sourceHash?: string;
}

export const ARTBOARD_BOARD_SIZE = { height: 400, width: 640 } as const;

const text = z.string();
const coordinate = z.number().finite();
const size = z.number().finite().positive();

export const artboardBoardSourceSchema = z.object({
  /** Version tag of the file (its object ETag); null while the file does not exist. */
  hash: z.string().min(1).nullable(),
  kind: z.literal('file'),
  path: z.string().min(1),
});
export type ArtboardBoardSource = z.infer<typeof artboardBoardSourceSchema>;

export const artboardBoardSourceInputSchema = z.object({
  kind: z.literal('file'),
  path: z.string().min(1),
});
export type ArtboardBoardSourceInput = z.infer<typeof artboardBoardSourceInputSchema>;

export interface ArtboardPageView {
  id: string;
  name: string;
  sortOrder: number;
}

export interface ArtboardRoundView {
  batchId: string | null;
  chosenBoardId: string | null;
  id: string;
  pageId: string;
  recommendedBoardId: string | null;
  status: ArtboardRoundStatus;
  title: string;
}

export interface ArtboardGroupView {
  desc: string;
  id: string;
  kind: ArtboardGroupKind;
  pageId: string;
  // Page coordinates; the service derives it from the boards inside.
  rect: ArtboardRect;
  title: string;
}

export interface ArtboardBoardView {
  /**
   * The page plays media, loops an animation, draws on a canvas or changes its DOM from script;
   * known only once it has a snapshot.
   */
  dynamic?: boolean;
  expected: string | null;
  flowNodeId: string | null;
  groupId: string | null;
  id: string;
  pageId: string;
  // Page coordinates, also for a board inside a group.
  rect: ArtboardRect;
  roundId: string | null;
  /**
   * A screenshot of an HTML board at its width; null when there is none yet. While it is null or
   * stale, show the page itself.
   */
  snapshot?: ArtboardBoardSnapshot | null;
  // null for a decision board.
  source: ArtboardBoardSource | null;
  title: string;
  type: ArtboardBoardType;
}

export interface ArtboardEdgeView {
  condition: string | null;
  flowEdgeId: string | null;
  from: string;
  id: string;
  isDefault: boolean;
  label: string;
  to: string;
}

export interface ArtboardQuestionView {
  answered: boolean;
  boardId: string | null;
  content: string;
  groupId: string | null;
  id: string;
  pageId: string | null;
}

export interface ArtboardContent {
  boards: ArtboardBoardView[];
  edges: ArtboardEdgeView[];
  groups: ArtboardGroupView[];
  pages: ArtboardPageView[];
  questions: ArtboardQuestionView[];
  rounds: ArtboardRoundView[];
}

export interface ArtboardItem {
  acceptanceId: string | null;
  content: ArtboardContent;
  createdAt: Date;
  description: string | null;
  id: string;
  phase: ArtboardPhase;
  projectId: string | null;
  revision: number;
  taskId: string | null;
  title: string;
  topicId: string | null;
  updatedAt: Date;
}

// Who said it, as shown on the comment: the agent for an agent-signed row, else the person.
export interface ArtboardCommentAuthor {
  avatar: string | null;
  name: string | null;
}

export interface ArtboardCommentView {
  author?: ArtboardCommentAuthor | null;
  authorAgentId: string | null;
  authorUserId: string | null;
  content: string;
  createdAt: Date;
  id: string;
}

export interface ArtboardCommentThreadView extends ArtboardCommentView {
  anchor: ArtboardCommentAnchor | null;
  boardId: string | null;
  groupId: string | null;
  pageId: string | null;
  replies: ArtboardCommentView[];
  resolvedAt: Date | null;
  // The board moved to another source version after the comment was made.
  stale: boolean;
  // Unresolved, with a user message the agent has not been handed yet.
  unread: boolean;
}

const ref = z.string().min(1).optional();
const id = z.string().min(1);

const boardFields = {
  expected: text.optional(),
  groupId: id.optional(),
  h: size.optional(),
  pageId: id.optional(),
  recommended: z.boolean().optional(),
  roundId: id.optional(),
  source: artboardBoardSourceInputSchema.optional(),
  title: text,
  type: z.enum(ARTBOARD_BOARD_TYPES).optional(),
  w: size.optional(),
  x: coordinate,
  y: coordinate,
};

const groupFields = {
  desc: text.optional(),
  kind: z.enum(ARTBOARD_GROUP_KINDS),
  pageId: id.optional(),
  title: text,
};

export const artboardOpSchema = z.discriminatedUnion('type', [
  z.object({ page: z.object({ name: text.min(1) }), ref, type: z.literal('addPage') }),
  z.object({ id, patch: z.object({ name: text.min(1) }), type: z.literal('updatePage') }),
  z.object({ id, type: z.literal('removePage') }),
  z.object({
    ref,
    round: z.object({ batchId: id.optional(), pageId: id.optional(), title: text.min(1) }),
    type: z.literal('addRound'),
  }),
  z.object({ id, patch: z.object({ title: text.min(1) }), type: z.literal('updateRound') }),
  z.object({ group: z.object(groupFields), ref, type: z.literal('addGroup') }),
  z.object({
    id,
    patch: z.object({ desc: text, kind: z.enum(ARTBOARD_GROUP_KINDS), title: text }).partial(),
    type: z.literal('updateGroup'),
  }),
  z.object({ id, type: z.literal('removeGroup') }),
  z.object({ board: z.object(boardFields), ref, type: z.literal('addBoard') }),
  z.object({
    id,
    patch: z
      .object({
        ...boardFields,
        groupId: id.nullable(),
        roundId: id.nullable(),
      })
      .omit({ pageId: true, type: true })
      .partial(),
    type: z.literal('updateBoard'),
  }),
  z.object({ id, type: z.literal('removeBoard') }),
  z.object({
    edge: z.object({
      condition: text.optional(),
      from: id,
      isDefault: z.boolean().optional(),
      label: text.optional(),
      to: id,
    }),
    ref,
    type: z.literal('addEdge'),
  }),
  z.object({ id, type: z.literal('removeEdge') }),
  z.object({ boardId: id, expected: text, type: z.literal('setCheck') }),
]);
export type ArtboardOp = z.infer<typeof artboardOpSchema>;
export type ArtboardOpType = ArtboardOp['type'];

export interface ArtboardResultLineInput {
  boardCount: number;
  groupCount: number;
  id: string;
  revision: number;
}

/** Where every artboard is listed in the app: under Docs, beside the knowledge bases. */
export const ARTBOARD_LIST_PATH = '/resource/artboards';

/** Root of an artboard's own standalone page, outside the Docs layout. */
export const ARTBOARD_PAGE_ROOT = '/artboards';

/**
 * An artboard's own page (`/artboards/:id`), without the workspace prefix
 * (navigation adds it). The old `/resource/artboards/:id` redirects here.
 */
export const artboardPagePath = (artboardId: string) =>
  `${ARTBOARD_PAGE_ROOT}/${encodeURIComponent(artboardId)}`;

export const formatArtboardResultLine = ({
  boardCount,
  groupCount,
  id: artboardId,
  revision,
}: ArtboardResultLineInput) =>
  `artboard ${artboardId} · revision ${revision} · ${groupCount} groups · ${boardCount} boards`;

const RESULT_LINE = /^artboard (\S+) · revision (\d+) · \d+ groups · \d+ boards$/m;

export const parseArtboardResultLine = (output: string) => {
  const match = RESULT_LINE.exec(output);
  return match ? { artboardId: match[1], revision: Number(match[2]) } : undefined;
};
