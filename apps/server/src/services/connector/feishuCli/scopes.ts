/**
 * What the Feishu CLI connector asks for.
 *
 * The connector works as the user: `lark-cli` runs with a user access token,
 * so every grant here is a user-identity scope and the agent can only reach
 * what the user can. The lists mirror `lark-cli`'s own per-domain user scopes
 * (`https://open.feishu.cn/lark-cli/apis/scopes.json`) for the domains the
 * connector covers. Names the platform does not know are ignored by the
 * app-creation confirm page, so this list only ever adds.
 */

const BASE_SCOPES = [
  'base:app:copy',
  'base:app:create',
  'base:app:read',
  'base:app:update',
  'base:dashboard:read',
  'base:field:create',
  'base:field:delete',
  'base:field:read',
  'base:field:update',
  'base:form:read',
  'base:history:read',
  'base:record:create',
  'base:record:delete',
  'base:record:read',
  'base:record:update',
  'base:table:create',
  'base:table:delete',
  'base:table:read',
  'base:table:update',
  'base:view:read',
  'base:view:write_only',
];

const DOCS_SCOPES = [
  'board:whiteboard:node:create',
  'board:whiteboard:node:read',
  'docs:document.comment:create',
  'docs:document.comment:read',
  'docs:document.content:read',
  'docs:document.media:download',
  'docs:document.media:upload',
  'docs:document:export',
  'docs:document:import',
  'docx:document:create',
  'docx:document:readonly',
  'docx:document:write_only',
  'search:docs:read',
];

const SHEETS_SCOPES = [
  'sheets:spreadsheet.meta:read',
  'sheets:spreadsheet.meta:write_only',
  'sheets:spreadsheet:create',
  'sheets:spreadsheet:read',
  'sheets:spreadsheet:write_only',
];

const WIKI_SCOPES = [
  'wiki:node:create',
  'wiki:node:read',
  'wiki:node:retrieve',
  'wiki:space:read',
  'wiki:space:retrieve',
];

const DRIVE_SCOPES = [
  'drive:drive.metadata:readonly',
  'drive:file:download',
  'drive:file:upload',
  'space:document:retrieve',
  'space:folder:create',
];

const CONTACT_SCOPES = ['contact:user.basic_profile:readonly', 'contact:user:search'];

/** User-identity scopes the created app is granted and the user authorizes. */
export const FEISHU_CLI_USER_SCOPES: string[] = [
  ...new Set([
    ...BASE_SCOPES,
    ...DOCS_SCOPES,
    ...SHEETS_SCOPES,
    ...WIKI_SCOPES,
    ...DRIVE_SCOPES,
    ...CONTACT_SCOPES,
  ]),
];

/**
 * App-creation addons: start from the minimal base (`preset: false` drops the
 * bot template's messaging scopes and events, which a CLI connector has no use
 * for) and grant only the user scopes above.
 */
export const FEISHU_CLI_APP_ADDONS = {
  preset: false,
  scopes: { user: FEISHU_CLI_USER_SCOPES },
};

/** What the user authorizes; `offline_access` returns a refresh token. */
export const FEISHU_CLI_AUTHORIZATION_SCOPE = [...FEISHU_CLI_USER_SCOPES, 'offline_access'].join(
  ' ',
);
