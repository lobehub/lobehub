import type { DocumentSizeInfo } from '@lobechat/types';

import type { DocumentSizeRefusal } from '@/store/document/slices/editor/sizeLimit';

/** Writes that grow the page are refused past this share of the limit. */
export const SIZE_GRACE_RATIO = 1.1;

export interface SizeNotice {
  bodyBytes: number;
  /** How far the page is into its limit: `warn` from 80%, `grace` past 100%, `blocked` past 110%. */
  kind: 'blocked' | 'grace' | 'warn';
  limit: number;
  /** Share of the limit in whole percent; never 100 once the page is past the limit. */
  percent: number;
  plan?: string;
  /**
   * The last save was refused, so the edits on screen are not stored. A
   * `blocked` page whose save did not grow it is stored, and this is false.
   */
  refused: boolean;
  /** Bytes the page can still grow before saves are refused. */
  remaining: number;
}

const toPercent = (bodyBytes: number, limit: number) => {
  const percent = Math.floor((bodyBytes / limit) * 100);
  return bodyBytes > limit ? Math.max(percent, 101) : percent;
};

/**
 * Decides the size notice from what the server last said: the size a save
 * reported, or a refused save (which wins, since the page on screen is the
 * refused one). The client never measures the page itself, which would mean
 * serializing it on every keystroke.
 */
export const resolveSizeNotice = ({
  refusal,
  size,
}: {
  refusal?: DocumentSizeRefusal;
  size?: DocumentSizeInfo;
}): SizeNotice | undefined => {
  const source = refusal
    ? { ...refusal, state: 'blocked' as const }
    : size?.limit
      ? { bodyBytes: size.bodyBytes, limit: size.limit, plan: size.plan, state: size.state }
      : undefined;
  if (!source || source.state === 'ok') return;

  const { bodyBytes, limit, plan, state } = source;
  return {
    bodyBytes,
    kind: state,
    limit,
    percent: toPercent(bodyBytes, limit),
    plan,
    refused: !!refusal,
    remaining: Math.max(0, Math.floor(limit * SIZE_GRACE_RATIO) - bodyBytes),
  };
};

/**
 * Which banner a notice shows over the body, if any. Below the limit the
 * header's usage pill is enough.
 *
 * - `grace`: past the limit, within its 10% grace: saves still land.
 * - `refused`: a save that grew the page was refused; the edits are not stored.
 * - `saved`: past the grace, but the last save did not grow the page, so it was
 *   stored. Only growing the page is refused, and the banner must not say the
 *   edits were lost.
 * - `room`: a room page past the grace. The room takes no edit, so the way on
 *   is leaving it to trim the page alone (`canLeaveRoom`), or upgrading.
 * - `roomReadOnly`: the same, for a page that cannot leave its room (large
 *   documents off): only the upgrade is offered.
 */
export type SizeBannerVariant = 'grace' | 'refused' | 'room' | 'roomReadOnly' | 'saved';

export const getSizeBannerVariant = (
  notice?: SizeNotice,
  { canLeaveRoom, room }: { canLeaveRoom?: boolean; room?: boolean } = {},
): SizeBannerVariant | undefined => {
  if (!notice || notice.kind === 'warn') return;
  if (notice.kind === 'grace') return 'grace';
  if (room) return canLeaveRoom ? 'room' : 'roomReadOnly';
  return notice.refused ? 'refused' : 'saved';
};

export { formatDocumentBytes } from '@/utils/formatDocumentBytes';
