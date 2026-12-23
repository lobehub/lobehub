import { type SQL, sql } from 'drizzle-orm';

import { userSettings, type UserSettingsItem } from '../schemas';

// Settings which decide what tools a run may use. All others (approval mode,
// allow list, voice, appearance...) must not invalidate an authorized call.
const grants = (tool: SQL, memory: SQL, market: SQL) => sql`jsonb_build_array(
  ${tool}->'uninstalledBuiltinTools',
  ${tool}->'uninstalledBuiltinToolsByWorkspace',
  ${memory}->'enabled',
  coalesce(${market}->>'accessToken','')<>'')`;
const column = (name: 'market' | 'memory' | 'tool') => sql`${userSettings[name]}`;
const revision = sql`coalesce((${userSettings.tool}->>'grantRevision')::int,0)`;

/** The part of the settings bound to a tool version. The revision tells a
 * permission which was withdrawn and restored apart from an unchanged one.
 * Saving the first unrelated preference creates the row and changes nothing. */
export const settingsGrantStamp = (userId: string, workspaceId?: string | null) =>
  sql`coalesce((select jsonb_build_array(
    tool->'grantRevision',
    ${workspaceId ? sql`tool->'uninstalledBuiltinToolsByWorkspace'->${workspaceId}::text` : sql`tool->'uninstalledBuiltinTools'`},
    memory->'enabled',
    coalesce(market->>'accessToken','')<>'') from user_settings where id=${userId}),
    '[null,null,null,false]'::jsonb)`;

/** The part of the settings that only shapes instructions. */
export const settingsInstructionStamp = (userId: string) =>
  sql`coalesce((select jsonb_build_array(general->'timezone',general->'responseLanguage')
    from user_settings where id=${userId}),'[null,null]'::jsonb)`;

type Values = { [K in keyof UserSettingsItem]?: SQL | UserSettingsItem[K] };

/** Advance the revision in the statement that changes a grant. A client can
 * replace the whole column from an old snapshot, so its value is never used. */
export function withGrantRevision(values: Values): Values {
  if (!('tool' in values || 'memory' in values || 'market' in values)) return values;
  const next = (name: 'market' | 'memory' | 'tool') => {
    const value = values[name];
    if (value === undefined) return column(name);
    return typeof value === 'object' && value && 'getSQL' in value
      ? (value as SQL)
      : sql`${JSON.stringify(value)}::jsonb`;
  };
  const tool = sql`nullif((${next('tool')}),'null'::jsonb)`;
  const before = grants(column('tool'), column('memory'), column('market'));
  const after = grants(tool, next('memory'), next('market'));
  return {
    ...values,
    tool: sql`case
      when ${before} is distinct from ${after}
        then coalesce(${tool},'{}'::jsonb)||jsonb_build_object('grantRevision',${revision}+1)
      when ${userSettings.tool} ? 'grantRevision'
        then coalesce(${tool},'{}'::jsonb)||jsonb_build_object('grantRevision',${revision})
      else ${tool}-'grantRevision' end`,
  };
}
