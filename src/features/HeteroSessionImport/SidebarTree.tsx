import type { HeteroSessionDirGroup, HeteroSessionDirPref } from '@lobechat/types';
import { ClaudeCode, Codex } from '@lobehub/icons';
import {
  ActionIcon,
  cssVar as cssVarValue,
  DraggablePanel,
  Flexbox,
  Icon,
  ScrollShadow,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, Eye, EyeOff, Folder, FolderGit2, Timer, X } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import { sidebarTreeRowMarker } from './markers.stylex';
import { baseName, dirKeyOf } from './utils';

const styles = stylex.create({
  child: {
    backgroundColor: { ':hover': cssVar.colorFillTertiary, 'default': null },
    borderRadius: cssVar.borderRadius,
    cursor: 'pointer',
    height: 32,
    paddingBlock: 0,
    paddingInlineEnd: 8,
    paddingInlineStart: 28,
  },
  childActive: {
    backgroundColor: cssVar.colorFillSecondary,
  },
  parent: {
    backgroundColor: { ':hover': cssVar.colorFillTertiary, 'default': null },
    borderRadius: cssVar.borderRadius,
    cursor: 'pointer',
    paddingBlock: 6,
    paddingInline: 8,
  },
  sidebar: {
    height: '100%',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: 8,
    width: '100%',
  },
  treeActions: {
    alignItems: 'center',
    display: {
      default: 'none',
      [stylex.when.ancestor(':hover', sidebarTreeRowMarker)]: 'flex',
    },
    flex: 'none',
    gap: 2,
  },
  treeCount: {
    display: {
      default: null,
      [stylex.when.ancestor(':hover', sidebarTreeRowMarker)]: 'none',
    },
  },
});

const BRAND = { 'claude-code': ClaudeCode, 'codex': Codex } as const;
const AGENT_LABEL = { 'claude-code': 'Claude Code', 'codex': 'Codex' } as const;
const SOURCES = ['claude-code', 'codex'] as const;

export type TreeScope = string; // 'all' | source | `${source}::${dir}`

interface SidebarTreeProps {
  groups: HeteroSessionDirGroup[];
  onScopeChange: (scope: TreeScope) => void;
  onSetPref: (key: string, pref: HeteroSessionDirPref | null) => void;
  scope: TreeScope;
}

const SidebarTree = memo<SidebarTreeProps>(({ groups, scope, onScopeChange, onSetPref }) => {
  const { t } = useTranslation('topic');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [showIgnored, setShowIgnored] = useState(false);

  const watched = groups.filter((g) => g.dirPref === 'watched');
  const ignored = groups.filter((g) => g.dirPref === 'ignored');
  const totalCount = groups
    .filter((g) => g.dirPref !== 'ignored')
    .reduce((sum, g) => sum + g.sessionCount, 0);

  const renderDirRow = (group: HeteroSessionDirGroup, leading: React.ReactNode) => {
    const key = dirKeyOf(group.source, group.workingDirectory);
    const isWatched = group.dirPref === 'watched';
    return (
      <Tooltip key={key} placement="right" title={group.workingDirectory}>
        <Flexbox
          horizontal
          align="center"
          gap={8}
          justify="space-between"
          className={
            stylex.props(styles.child, scope === key && styles.childActive, sidebarTreeRowMarker)
              .className
          }
          onClick={() => onScopeChange(key)}
        >
          <Flexbox horizontal align="center" gap={6} style={{ fontSize: 13, minWidth: 0 }}>
            {leading}
            <Text ellipsis fontSize={13}>
              {baseName(group.workingDirectory)}
            </Text>
          </Flexbox>
          <span {...stylex.props(styles.treeActions)} onClick={(e) => e.stopPropagation()}>
            {isWatched ? (
              <Tooltip title={t('heteroImport.action.unwatch')}>
                <ActionIcon icon={X} size="small" onClick={() => onSetPref(key, null)} />
              </Tooltip>
            ) : (
              <>
                <Tooltip title={t('heteroImport.action.watch')}>
                  <ActionIcon icon={Timer} size="small" onClick={() => onSetPref(key, 'watched')} />
                </Tooltip>
                <Tooltip title={t('heteroImport.action.ignore')}>
                  <ActionIcon
                    icon={EyeOff}
                    size="small"
                    onClick={() => {
                      onSetPref(key, 'ignored');
                      if (scope === key) onScopeChange(group.source);
                    }}
                  />
                </Tooltip>
              </>
            )}
          </span>
          <Text className={stylex.props(styles.treeCount).className} fontSize={12} type="secondary">
            {group.sessionCount}
          </Text>
        </Flexbox>
      </Tooltip>
    );
  };

  return (
    <DraggablePanel
      backgroundColor={cssVarValue.colorBgLayout}
      defaultSize={{ width: 232 }}
      expandable={false}
      maxWidth={420}
      minWidth={180}
      placement="left"
    >
      <ScrollShadow className={stylex.props(styles.sidebar).className}>
        <Flexbox
          horizontal
          align="center"
          className={stylex.props(styles.parent, scope === 'all' && styles.childActive).className}
          justify="space-between"
          onClick={() => onScopeChange('all')}
        >
          <Text fontSize={13} weight={scope === 'all' ? 600 : 400}>
            {t('heteroImport.allSessions')}
          </Text>
          <Text fontSize={12} type="secondary">
            {totalCount.toLocaleString()}
          </Text>
        </Flexbox>

        {watched.length > 0 && (
          <Flexbox style={{ marginBottom: 4 }}>
            <Flexbox
              horizontal
              align="center"
              className={stylex.props(styles.parent).className}
              gap={4}
              style={{ fontSize: 13 }}
              onClick={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  if (next.has('watched')) next.delete('watched');
                  else next.add('watched');
                  return next;
                })
              }
            >
              <Icon
                icon={ChevronRight}
                style={{
                  transform: collapsed.has('watched') ? 'none' : 'rotate(90deg)',
                  transition: 'transform .15s',
                }}
              />
              <Icon icon={Timer} style={{ opacity: 0.55 }} />
              <Text fontSize={13} style={{ flex: 1 }} weight={500}>
                {t('heteroImport.watchedGroup')}
              </Text>
              <Text fontSize={12} type="secondary">
                {watched.length}
              </Text>
            </Flexbox>
            {!collapsed.has('watched') &&
              watched.map((group) => {
                const Brand = BRAND[group.source];
                return renderDirRow(group, <Brand size="1em" style={{ flex: 'none' }} />);
              })}
          </Flexbox>
        )}

        {SOURCES.map((source) => {
          const dirs = groups.filter((g) => g.source === source && !g.dirPref);
          if (dirs.length === 0) return null;
          const open = !collapsed.has(source);
          const count = dirs.reduce((sum, g) => sum + g.sessionCount, 0);
          const Brand = BRAND[source];
          return (
            <Flexbox key={source}>
              <Flexbox
                horizontal
                align="center"
                gap={4}
                style={{ fontSize: 13 }}
                className={
                  stylex.props(styles.parent, scope === source && styles.childActive).className
                }
                onClick={() => onScopeChange(source)}
              >
                <Icon
                  icon={ChevronRight}
                  style={{
                    transform: open ? 'rotate(90deg)' : 'none',
                    transition: 'transform .15s',
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(source)) next.delete(source);
                      else next.add(source);
                      return next;
                    });
                  }}
                />
                <Brand size="1em" />
                <Text fontSize={13} style={{ flex: 1 }} weight={scope === source ? 600 : 500}>
                  {AGENT_LABEL[source]}
                </Text>
                <Text fontSize={12} type="secondary">
                  {count}
                </Text>
              </Flexbox>
              {open &&
                dirs.map((group) =>
                  renderDirRow(
                    group,
                    <Icon
                      icon={group.isGit ? FolderGit2 : Folder}
                      style={{ flex: 'none', opacity: 0.55 }}
                    />,
                  ),
                )}
            </Flexbox>
          );
        })}

        {ignored.length > 0 && (
          <Flexbox style={{ marginTop: 8 }}>
            <Flexbox
              horizontal
              align="center"
              className={stylex.props(styles.parent).className}
              gap={4}
              style={{ fontSize: 12 }}
              onClick={() => setShowIgnored((v) => !v)}
            >
              <Icon
                icon={ChevronRight}
                style={{
                  transform: showIgnored ? 'rotate(90deg)' : 'none',
                  transition: 'transform .15s',
                }}
              />
              <Text fontSize={12} type="secondary">
                {t('heteroImport.ignoredGroup', { count: ignored.length })}
              </Text>
            </Flexbox>
            {showIgnored &&
              ignored.map((group) => {
                const key = dirKeyOf(group.source, group.workingDirectory);
                const Brand = BRAND[group.source];
                return (
                  <Tooltip key={key} placement="right" title={group.workingDirectory}>
                    <Flexbox
                      horizontal
                      align="center"
                      className={stylex.props(styles.child, sidebarTreeRowMarker).className}
                      gap={8}
                      justify="space-between"
                      style={{ opacity: 0.55 }}
                    >
                      <Flexbox
                        horizontal
                        align="center"
                        gap={6}
                        style={{ fontSize: 13, minWidth: 0 }}
                      >
                        <Brand size="1em" style={{ flex: 'none' }} />
                        <Text ellipsis fontSize={13}>
                          {baseName(group.workingDirectory)}
                        </Text>
                      </Flexbox>
                      <span
                        {...stylex.props(styles.treeActions)}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Tooltip title={t('heteroImport.action.restore')}>
                          <ActionIcon
                            icon={Eye}
                            size="small"
                            onClick={() => onSetPref(key, null)}
                          />
                        </Tooltip>
                      </span>
                    </Flexbox>
                  </Tooltip>
                );
              })}
          </Flexbox>
        )}
      </ScrollShadow>
    </DraggablePanel>
  );
});

export default SidebarTree;
