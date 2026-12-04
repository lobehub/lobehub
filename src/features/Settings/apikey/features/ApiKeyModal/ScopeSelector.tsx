'use client';

import { Alert, Checkbox, Flexbox, Icon, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check, TriangleAlert } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import type { ApiKeyScope } from '@/const/apiKeyScope';
import {
  API_KEY_FULL_ACCESS_SCOPE,
  isExplicitApiKeyScope,
  isFullAccessApiKey,
  isValidApiKeyScope,
} from '@/const/apiKeyScope';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  disabled: { pointerEvents: 'none', opacity: 0.45 },
  fullAccessRow: {
    display: 'flex',
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    rowGap: densityTokens['--lobe-density-content-gap'],
    columnGap: densityTokens['--lobe-density-section-gap'],
    // same card treatment as the full-access row so the whole Scope block
    // reads as one system
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  grantCheck: { flex: 'none', color: cssVar.colorSuccess },
  /* Granted-only list: one row per domain the key actually reaches. Hairline
     separators, no card-in-card — the surrounding card is the container. */
  grantList: {
    paddingBlock: '4px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  grantRow: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: { 'default': 'solid', ':last-child': 'none' },
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  groupTitle: { fontSize: '12px', color: cssVar.colorTextSecondary },
  /* The explicit device-operate grant: same card as the full-access row, with a
     warning edge once ticked so the risky choice reads as one. */
  operateRow: {
    display: 'flex',
    gap: '12px',
    alignItems: 'flex-start',
    padding: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  operateRowChecked: { borderColor: cssVar.colorWarningBorder },
  scopeRow: { flexWrap: 'wrap' },
});

/**
 * Scope groups shown to the user. Most domains carry read and write scopes;
 * usage is intentionally read-only, while several domains carry additional
 * high-risk tiers that are separate from plain write:
 *
 * - `model:invoke` burns money;
 * - `agent:credential:write` installs a secret into one of an agent's
 *   accounts — managing the agent's accounts must not imply that;
 * - `agent:transfer` moves an agent out of its workspace or to another
 *   member — editing an agent must not imply taking it away;
 * - `tool:invoke` runs connector / MCP tools with their stored credentials —
 *   managing connectors must not imply acting through them;
 * - `widget:publish` runs and publishes widget scripts with the owner's
 *   connector credentials — editing a widget must not imply that;
 * - `device:operate` runs commands on the user's machines. It is an explicit
 *   scope — full access does not carry it — so it is not in the grid the
 *   full-access switch disables but in its own row ({@link DeviceOperateRow}).
 *
 * Artifacts only carry their high-risk tier: `artifact:publish` puts HTML on a
 * public URL, and there is nothing to read.
 */
type ScopeGroupKey =
  | 'agent'
  | 'artifact'
  | 'bot'
  | 'chat'
  | 'dashboard'
  | 'device'
  | 'document'
  | 'file'
  | 'generation'
  | 'knowledge'
  | 'mcp'
  | 'model'
  | 'oauthApp'
  | 'project'
  | 'run'
  | 'share'
  | 'trash'
  | 'usage'
  | 'user'
  | 'webhook'
  | 'widget'
  | 'workspace';

/**
 * Labels an extra scope can carry. Kept as literals (not `string`) so the
 * `t()` calls stay inside the generated key union.
 */
type ScopeExtraLabel =
  | 'apikey.scopes.agentCredential'
  | 'apikey.scopes.agentTransfer'
  | 'apikey.scopes.artifactPublish'
  | 'apikey.scopes.deviceOperate'
  | 'apikey.scopes.invoke'
  | 'apikey.scopes.modelInvoke'
  | 'apikey.scopes.publish'
  | 'apikey.scopes.toolInvoke'
  | 'apikey.scopes.widgetPublish';

interface ScopeGroup {
  /**
   * Higher-risk scopes in the same domain. Each gets its own checkbox in the
   * creation grid and its own entry in the granted-scopes overview; the two
   * labels differ because the grid spells the act out while the overview lists
   * grants next to "Read" / "Write".
   */
  readonly extras?: readonly {
    readonly createLabel: ScopeExtraLabel;
    readonly overviewLabel: ScopeExtraLabel;
    readonly scope: ApiKeyScope;
  }[];
  readonly key: ScopeGroupKey;
  readonly label: `apikey.scopes.groups.${ScopeGroupKey}`;
  readonly read?: ApiKeyScope;
  readonly write?: ApiKeyScope;
}

const SCOPE_GROUPS: readonly ScopeGroup[] = [
  {
    key: 'agent',
    label: 'apikey.scopes.groups.agent',
    read: 'agent:read',
    write: 'agent:write',
    extras: [
      {
        createLabel: 'apikey.scopes.agentCredential',
        overviewLabel: 'apikey.scopes.agentCredential',
        scope: 'agent:credential:write',
      },
      {
        createLabel: 'apikey.scopes.agentTransfer',
        overviewLabel: 'apikey.scopes.agentTransfer',
        scope: 'agent:transfer',
      },
    ],
  },
  { key: 'chat', label: 'apikey.scopes.groups.chat', read: 'chat:read', write: 'chat:write' },
  // Agent bots (channels) and sending as one (`/api/v1/bots`); credentials are always masked.
  { key: 'bot', label: 'apikey.scopes.groups.bot', read: 'bot:read', write: 'bot:write' },
  // Agent runs over the REST API; starting one also takes `model:invoke`.
  { key: 'run', label: 'apikey.scopes.groups.run', read: 'run:read', write: 'run:write' },
  {
    key: 'model',
    label: 'apikey.scopes.groups.model',
    read: 'model:read',
    write: 'model:write',
    extras: [
      {
        createLabel: 'apikey.scopes.modelInvoke',
        overviewLabel: 'apikey.scopes.invoke',
        scope: 'model:invoke',
      },
    ],
  },
  { key: 'file', label: 'apikey.scopes.groups.file', read: 'file:read', write: 'file:write' },
  {
    key: 'generation',
    label: 'apikey.scopes.groups.generation',
    read: 'generation:read',
    write: 'generation:write',
  },
  {
    key: 'knowledge',
    label: 'apikey.scopes.groups.knowledge',
    read: 'knowledge:read',
    write: 'knowledge:write',
  },
  {
    key: 'mcp',
    label: 'apikey.scopes.groups.mcp',
    read: 'mcp:read',
    write: 'mcp:write',
    extras: [
      {
        createLabel: 'apikey.scopes.toolInvoke',
        overviewLabel: 'apikey.scopes.invoke',
        scope: 'tool:invoke',
      },
    ],
  },
  {
    key: 'oauthApp',
    label: 'apikey.scopes.groups.oauthApp',
    read: 'oauth_app:read',
    write: 'oauth_app:write',
  },
  { key: 'trash', label: 'apikey.scopes.groups.trash', read: 'trash:read', write: 'trash:write' },
  { key: 'share', label: 'apikey.scopes.groups.share', read: 'share:read', write: 'share:write' },
  {
    key: 'project',
    label: 'apikey.scopes.groups.project',
    read: 'project:read',
    write: 'project:write',
  },
  {
    key: 'widget',
    label: 'apikey.scopes.groups.widget',
    read: 'widget:read',
    write: 'widget:write',
    extras: [
      {
        createLabel: 'apikey.scopes.widgetPublish',
        overviewLabel: 'apikey.scopes.widgetPublish',
        scope: 'widget:publish',
      },
    ],
  },
  {
    key: 'dashboard',
    label: 'apikey.scopes.groups.dashboard',
    read: 'dashboard:read',
    write: 'dashboard:write',
  },
  {
    key: 'artifact',
    label: 'apikey.scopes.groups.artifact',
    extras: [
      {
        createLabel: 'apikey.scopes.artifactPublish',
        overviewLabel: 'apikey.scopes.publish',
        scope: 'artifact:publish',
      },
    ],
  },
  {
    key: 'device',
    label: 'apikey.scopes.groups.device',
    read: 'device:read',
    extras: [
      {
        createLabel: 'apikey.scopes.deviceOperate',
        overviewLabel: 'apikey.scopes.deviceOperate',
        scope: 'device:operate',
      },
    ],
  },
  {
    key: 'document',
    label: 'apikey.scopes.groups.document',
    read: 'document:read',
    write: 'document:write',
  },
  { key: 'usage', label: 'apikey.scopes.groups.usage', read: 'usage:read' },
  // Developer webhook endpoints and their delivery log (`/api/v1/webhooks`).
  {
    key: 'webhook',
    label: 'apikey.scopes.groups.webhook',
    read: 'webhook:read',
    write: 'webhook:write',
  },
  {
    key: 'workspace',
    label: 'apikey.scopes.groups.workspace',
    read: 'workspace:read',
    write: 'workspace:write',
  },
  { key: 'user', label: 'apikey.scopes.groups.user', read: 'user:read', write: 'user:write' },
];

export interface ScopeOverviewProps {
  scopes: string[];
}

/**
 * What the key can actually do, one row per granted domain.
 *
 * Deliberately NOT the creation grid frozen read-only: creation must offer
 * every option because you are choosing, but inspection answers "what does
 * this key reach", and a 15-cell grid with 4 ticks buries that answer in the
 * 11 it doesn't have. Granted scopes are rendered verbatim from storage (no
 * write→read derivation), so the list stays an honest mirror of the database.
 */
export const ScopeOverview: FC<ScopeOverviewProps> = ({ scopes }) => {
  const { t } = useTranslation('auth');
  const scopeSet = new Set(scopes);
  const separator = t('apikey.scopes.separator');

  const grants = SCOPE_GROUPS.flatMap((group) => {
    const actions = [
      group.read && scopeSet.has(group.read) && t('apikey.scopes.read'),
      group.write && scopeSet.has(group.write) && t('apikey.scopes.write'),
      ...(group.extras ?? []).map((extra) => scopeSet.has(extra.scope) && t(extra.overviewLabel)),
    ].filter(Boolean) as string[];

    return actions.length > 0 ? [{ actions, key: group.key, label: t(group.label) }] : [];
  });

  // A restricted key always carries at least one scope, but never render an
  // empty bordered box if that invariant ever breaks.
  if (grants.length === 0) return <Text type={'secondary'}>{t('apikey.scopes.none')}</Text>;

  return (
    <Flexbox className={stylex.props(styles.grantList).className}>
      {grants.map((grant) => (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.grantRow).className}
          gap={10}
          key={grant.key}
        >
          <Check className={stylex.props(styles.grantCheck).className} size={16} />
          <span style={{ fontSize: 13 }}>
            <strong>{grant.label}</strong>
            {t('apikey.scopes.grantJoin')}
            {grant.actions.join(separator)}
          </span>
        </Flexbox>
      ))}
    </Flexbox>
  );
};

/**
 * Scopes a scope cannot work without. The server enforces these pairs — a
 * credential write is still an agent write — so a key holding the dependent
 * scope alone would be refused on every call it advertises.
 */
const SCOPE_PREREQUISITES: Partial<Record<ApiKeyScope, readonly ApiKeyScope[]>> = {
  'agent:credential:write': ['agent:write'],
  'agent:transfer': ['agent:write'],
  // A run executes the widget's script as it stands; the key must be able to read it.
  'widget:publish': ['widget:read'],
  'device:operate': ['device:read'],
};

/** Each scope's prerequisites, with every `:write` needing its `:read` twin when one exists. */
const prerequisitesOf = (scope: ApiKeyScope): ApiKeyScope[] => {
  const required = [...(SCOPE_PREREQUISITES[scope] ?? [])];
  if (scope.endsWith(':write')) {
    const twin = scope.replace(/:write$/, ':read') as ApiKeyScope;
    if (isValidApiKeyScope(twin)) required.push(twin);
  }
  return required;
};

/**
 * The selection after toggling one scope. Checking adds everything it needs;
 * unchecking drops everything that needed it, so the grid never shows a scope
 * the key could not actually use.
 */
export const toggleScopeSelection = (
  selected: readonly ApiKeyScope[],
  scope: ApiKeyScope,
  checked: boolean,
): ApiKeyScope[] => {
  const next = new Set(selected);

  if (checked) {
    const pending = [scope];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (next.has(current) && current !== scope) continue;
      next.add(current);
      pending.push(...prerequisitesOf(current));
    }
  } else {
    const pending = [scope];
    while (pending.length > 0) {
      const current = pending.pop()!;
      next.delete(current);
      for (const candidate of next) {
        if (prerequisitesOf(candidate).includes(current)) pending.push(candidate);
      }
    }
  }

  return [...next];
};

/**
 * The scope list to store. Full access is `['*']` plus whichever explicit
 * scopes (`device:operate`) were ticked beside it — `*` never carries them.
 */
export const toStoredScopes = (fullAccess: boolean, selected: readonly ApiKeyScope[]) =>
  fullAccess
    ? [API_KEY_FULL_ACCESS_SCOPE, ...selected.filter((scope) => isExplicitApiKeyScope(scope))]
    : [...selected];

/** The editor state for a stored scope list — the inverse of {@link toStoredScopes}. */
export const fromStoredScopes = (scopes: string[] | null | undefined) => {
  const fullAccess = isFullAccessApiKey(scopes);
  const stored = (scopes ?? []).filter(isValidApiKeyScope);

  // with full access only the explicit grants are stored; bring back what they need
  const selected = fullAccess
    ? stored
        .filter((scope) => isExplicitApiKeyScope(scope))
        .reduce<ApiKeyScope[]>((next, scope) => toggleScopeSelection(next, scope, true), [])
    : stored;

  return { fullAccess, selected };
};

interface DeviceOperateRowProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * The `device:operate` grant. Kept out of the grid so it stays reachable when
 * full access is on (full access does not include it), and says what it
 * risks the moment it is ticked.
 */
const DeviceOperateRow: FC<DeviceOperateRowProps> = ({ checked, onChange }) => {
  const { t } = useTranslation('auth');

  return (
    <Flexbox gap={8}>
      <div {...stylex.props(styles.operateRow, checked && styles.operateRowChecked)}>
        <Checkbox checked={checked} onChange={onChange} />
        <Flexbox gap={2}>
          <Text style={{ fontSize: 14 }}>{t('apikey.form.fields.scopes.deviceOperate')}</Text>
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            {t('apikey.form.fields.scopes.deviceOperateDescription')}
          </Text>
        </Flexbox>
      </div>
      {checked && (
        <Alert
          icon={<Icon icon={TriangleAlert} />}
          title={t('apikey.form.fields.scopes.deviceOperateWarning')}
          type={'warning'}
        />
      )}
    </Flexbox>
  );
};

export interface ScopeSelectorProps {
  fullAccess: boolean;
  onFullAccessChange: (fullAccess: boolean) => void;
  onSelectedChange: (selected: ApiKeyScope[]) => void;
  selected: ApiKeyScope[];
}

const ScopeSelector: FC<ScopeSelectorProps> = ({
  fullAccess,
  onFullAccessChange,
  onSelectedChange,
  selected,
}) => {
  const { t } = useTranslation('auth');
  const selectedSet = new Set(selected);
  const toggle = (scope: ApiKeyScope, checked: boolean) =>
    onSelectedChange(toggleScopeSelection(selected, scope, checked));

  return (
    <Flexbox gap={12}>
      <div {...stylex.props(styles.fullAccessRow)}>
        <Flexbox gap={2}>
          <Text style={{ fontSize: 14 }}>{t('apikey.form.fields.scopes.fullAccess')}</Text>
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            {t('apikey.form.fields.scopes.fullAccessDescription')}
          </Text>
        </Flexbox>
        <Switch checked={fullAccess} onChange={onFullAccessChange} />
      </div>

      <div {...stylex.props(fullAccess ? styles.disabled : undefined)}>
        <Flexbox gap={10}>
          <div {...stylex.props(styles.grid)}>
            {SCOPE_GROUPS.map((group) => (
              <Flexbox gap={4} key={group.key}>
                <span {...stylex.props(styles.groupTitle)}>{t(group.label)}</span>
                <Flexbox horizontal className={stylex.props(styles.scopeRow).className} gap={12}>
                  {group.read && (
                    <Checkbox
                      checked={selectedSet.has(group.read)}
                      disabled={fullAccess}
                      onChange={(checked) => group.read && toggle(group.read, checked)}
                    >
                      {t('apikey.scopes.read')}
                    </Checkbox>
                  )}
                  {group.write && (
                    <Checkbox
                      checked={selectedSet.has(group.write)}
                      disabled={fullAccess}
                      onChange={(checked) => group.write && toggle(group.write, checked)}
                    >
                      {t('apikey.scopes.write')}
                    </Checkbox>
                  )}
                  {group.extras
                    ?.filter((extra) => !isExplicitApiKeyScope(extra.scope))
                    .map((extra) => (
                      <Checkbox
                        checked={selectedSet.has(extra.scope)}
                        disabled={fullAccess}
                        key={extra.scope}
                        onChange={(checked) => toggle(extra.scope, checked)}
                      >
                        {t(extra.createLabel)}
                      </Checkbox>
                    ))}
                </Flexbox>
              </Flexbox>
            ))}
          </div>
        </Flexbox>
      </div>

      <DeviceOperateRow
        checked={selectedSet.has('device:operate')}
        onChange={(checked) => toggle('device:operate', checked)}
      />
    </Flexbox>
  );
};

export default ScopeSelector;
