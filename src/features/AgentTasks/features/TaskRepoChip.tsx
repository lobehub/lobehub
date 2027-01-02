'use client';

import { Github } from '@lobehub/icons';
import { Block, Checkbox, cssVar, Flexbox, Icon, Popover, Text, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, SquircleDashed } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { formatLockedControlTooltip } from '@/features/ChatInput/utils/lockedControlTooltip';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { sx } from '@/styles/sx';

import { taskExecutionStyles as styles } from './taskExecutionStyles';
import TaskPickerOption from './TaskPickerOption';

interface TaskRepoChipProps {
  /** The assignee whose configured repos are offered. */
  agentId: string;
  /**
   * Row class for the trigger. Omitted → the composer's compact chip; the task
   * detail's header row passes its own chip-sized class instead.
   */
  className?: string;
  disabled?: boolean;
  /** Selected repos, or `undefined` for none (the agent's own directory). */
  onChange: (repos: string[] | undefined) => void;
  value?: string[];
}

const getRepoName = (repo: string) => repo.split('/').findLast(Boolean) || repo;

/**
 * The working directory a task's runs start in, expressed as a repo selection.
 *
 * Only offered when the run lands in the cloud sandbox — the caller decides
 * that from the task's TARGET, because a repo identifier is the directory only
 * there. On a machine the directory is a path, and a repo name stored as one
 * would be a value the run cannot use. Like the directory picker it appears
 * once the task stops following the agent, so it carries no "follow" row.
 *
 * Reads the same source the chat composer's repo switcher does — the agent's
 * `heterogeneousProvider.env.GITHUB_REPOS` — so the two surfaces cannot offer
 * different repo sets for the same agent. An empty selection picks no repo:
 * the run falls back to the agent's per-device directory and then the device
 * default.
 */
const TaskRepoChip = memo<TaskRepoChipProps>(
  ({ agentId, className, disabled, onChange, value }) => {
    const { t } = useTranslation('chat');
    const [open, setOpen] = useState(false);

    const availableRepos: string[] = useAgentStore((s) => {
      const env = agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider?.env;
      try {
        return JSON.parse(env?.GITHUB_REPOS ?? '[]');
      } catch {
        return [];
      }
    });

    // Memoized so `toggleRepo` stays stable — `value ?? []` would mint a new
    // array on every render and invalidate the callback each time.
    const selected = useMemo(() => value ?? [], [value]);

    const toggleRepo = useCallback(
      (repo: string) => {
        if (disabled) return;
        const next = selected.includes(repo)
          ? selected.filter((item) => item !== repo)
          : [...selected, repo];
        // An empty selection is "no repo", not an empty list — collapse it back
        // to undefined so only the intent is persisted.
        onChange(next.length > 0 ? next : undefined);
      },
      [disabled, onChange, selected],
    );

    // No configured repos means no repo surface for this agent at all — better
    // absent than an empty picker that can only ever say "nothing here".
    if (availableRepos.length === 0) return null;

    const chipLabel =
      selected.length === 0
        ? t('heteroAgent.cloudRepo.notSet')
        : selected.length === 1
          ? getRepoName(selected[0])
          : t('heteroAgent.cloudRepo.multiSelected', { count: selected.length });

    const content = (
      <Flexbox
        aria-label={t('heteroAgent.cloudRepo.sectionTitle')}
        gap={4}
        role={'group'}
        style={{ minWidth: 280 }}
      >
        <div {...stylex.props(styles.sectionTitle)}>{t('heteroAgent.cloudRepo.sectionTitle')}</div>
        <div {...stylex.props(styles.scroll)}>
          {availableRepos.map((repo) => {
            const isChecked = selected.includes(repo);
            return (
              <TaskPickerOption
                checked={isChecked}
                disabled={disabled}
                key={repo}
                onSelect={() => toggleRepo(repo)}
              >
                {/* The row is the control; the box reports the state. Rendered
                    through the design-system checkbox so the glyph, the corner
                    and the contrast follow the theme instead of a hand-rolled
                    box that only looked right in one of them. */}
                <span {...stylex.props(styles.checkboxSlot)}>
                  <Checkbox checked={isChecked} />
                </span>
                <span {...stylex.props(styles.icon)}>
                  <Github size={ICON_SIZE.md} />
                </span>
                <Flexbox flex={1} style={{ minWidth: 0 }}>
                  <div {...stylex.props(styles.rowTitle)}>{getRepoName(repo)}</div>
                  <div {...stylex.props(styles.rowDesc)}>{repo}</div>
                </Flexbox>
              </TaskPickerOption>
            );
          })}
        </div>
      </Flexbox>
    );

    const isRow = Boolean(className);
    const repoIconSize = isRow ? ICON_SIZE.sm : ICON_SIZE.xs;
    const repoIcon =
      selected.length > 0 ? (
        <Github size={repoIconSize} />
      ) : (
        <Icon icon={SquircleDashed} size={repoIconSize} />
      );
    const trigger = isRow ? (
      <Block
        clickable
        horizontal
        align="center"
        {...sx(disabled && styles.triggerDisabled, className)}
        gap={8}
        variant={'borderless'}
      >
        <span
          style={{
            alignItems: 'center',
            color: cssVar.colorTextTertiary,
            display: 'inline-flex',
            flexShrink: 0,
            justifyContent: 'center',
            width: 16,
          }}
        >
          {repoIcon}
        </span>
        <Text
          ellipsis
          weight={selected.length > 0 ? 500 : undefined}
          style={{
            color: selected.length > 0 ? undefined : cssVar.colorTextTertiary,
            flex: 1,
            fontSize: 'inherit',
            minWidth: 0,
          }}
        >
          {chipLabel}
        </Text>
      </Block>
    ) : (
      <div {...stylex.props(styles.directoryTrigger, disabled && styles.triggerDisabled)}>
        {repoIcon}
        <Text ellipsis className={stylex.props(styles.chipLabel).className} fontSize={12}>
          {chipLabel}
        </Text>
        <Icon icon={ChevronDownIcon} size={ICON_SIZE.xs} />
      </div>
    );

    if (disabled) {
      return (
        <Tooltip
          title={formatLockedControlTooltip(
            t('taskExecution.workingDirectory'),
            t('taskExecution.fixedTip'),
          )}
        >
          {trigger}
        </Tooltip>
      );
    }

    return (
      <Popover
        content={content}
        open={open}
        placement="bottomLeft"
        styles={{ content: { padding: 4 } }}
        trigger="click"
        onOpenChange={setOpen}
      >
        {trigger}
      </Popover>
    );
  },
);

TaskRepoChip.displayName = 'TaskRepoChip';

export default TaskRepoChip;
