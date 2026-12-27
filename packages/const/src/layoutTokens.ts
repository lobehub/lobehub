import type { ActionIconProps } from '@lobehub/ui';
import type { FormProps } from '@lobehub/ui/form';

export const HEADER_HEIGHT = 64;
export const MOBILE_NABBAR_HEIGHT = 44;
export const MOBILE_TABBAR_HEIGHT = 48;
export const CHAT_TEXTAREA_MAX_HEIGHT = 800;
export const CHAT_TEXTAREA_HEIGHT = 160;
export const CHAT_TEXTAREA_HEIGHT_MOBILE = 108;
export const CHAT_SIDEBAR_WIDTH = 280;
export const CONVERSATION_MIN_WIDTH = 960;
/**
 * `DEFAULT_BLOCK_ANCHOR_PADDING` of `@lobehub/editor`: the side gutter the page
 * body reserves for block handles. Copied instead of imported so route skeletons
 * stay in the entry chunk without pulling in the editor (a test keeps it equal).
 */
export const PAGE_BLOCK_GUTTER = 54;
/**
 * Body width of a page: `@lobehub/editor` lays a document out as an article
 * (16px body, the larger heading scale) from a 720px editor, as the 14px panel below.
 */
export const PAGE_ARTICLE_MEASURE = 720;
/**
 * Page reading column, shared by the editor and its skeleton: the article
 * measure plus both block gutters and WideScreenContainer's 16px inline padding.
 */
export const PAGE_COLUMN_WIDTH = PAGE_ARTICLE_MEASURE + 2 * PAGE_BLOCK_GUTTER + 2 * 16;
/**
 * Column width of the agent share settings page (`/agent/:aid/share`). Its
 * visitor-page tab sets an editor beside a live preview, and every tab plus the
 * route skeleton share this one width so the link card never shifts on a tab
 * switch or when the page finishes loading.
 */
export const AGENT_SHARE_SETTINGS_WIDTH = 1280;

export const CHAT_PORTAL_WIDTH = 400;
export const CHAT_PORTAL_MAX_WIDTH = 1280;
export const CHAT_PORTAL_TOOL_UI_WIDTH = 600;
/** Opening width for task / goal-node detail panes — one column of status + activity. */
export const CHAT_PORTAL_TASK_WIDTH = 640;
/** For portal views that read as a document (acceptance report, evidence, screenshots) */
export const CHAT_PORTAL_WIDE_WIDTH = 840;
/**
 * Drag ceiling for a side conversation hosted in the portal panel (e.g. the
 * goal page's "ask about progress" chat). A conversation column must never
 * grow into a work surface, so it caps far below the work-view 1280.
 */
export const CHAT_PORTAL_CONVERSATION_MAX_WIDTH = 560;
/**
 * Width the conversation column needs to stay usable next to an open portal.
 * Below this the working sidebar yields, leaving conversation + portal.
 */
export const CONVERSATION_KEEP_WIDTH = 420;

export const MARKET_SIDEBAR_WIDTH = 400;
export const FOLDER_WIDTH = 270;
export const MAX_WIDTH = 1024;
export const FORM_STYLE: Pick<FormProps, 'itemMinWidth' | 'style'> = {
  itemMinWidth: 'max(34%, 240px)',
  style: { maxWidth: MAX_WIDTH, width: '100%' },
};
export const MOBILE_HEADER_ICON_SIZE: ActionIconProps['size'] = { blockSize: 36, size: 22 };
export const DESKTOP_HEADER_ICON_SIZE: ActionIconProps['size'] = { blockSize: 32, size: 20 };
export const DESKTOP_HEADER_ICON_SMALL_SIZE: ActionIconProps['size'] = { blockSize: 28, size: 16 };

export const HEADER_ICON_SIZE = (mobile?: boolean) =>
  mobile ? MOBILE_HEADER_ICON_SIZE : DESKTOP_HEADER_ICON_SIZE;
export const PWA_INSTALL_ID = 'pwa-install';
