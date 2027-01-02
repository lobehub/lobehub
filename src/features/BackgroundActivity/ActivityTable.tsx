import { Button, Empty, Flexbox, Icon, Skeleton } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronRightIcon,
  CpuIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useChatStore } from '@/store/chat';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import {
  type Activity,
  formatCpu,
  formatMemory,
  processTree,
  refreshActivities,
  useActivities,
} from './state';
import StopButton from './StopButton';

export const topicName = (id?: string) => {
  if (!id) return undefined;
  const state = useChatStore.getState();
  return (
    state.topicDetailMap[id]?.title ??
    Object.values(state.topicDataMap)
      .flatMap((data) => data.items)
      .find((topic) => topic.id === id)?.title
  );
};

const GRID = '16px minmax(0, 1fr) 88px 72px 56px 28px';

const gap = densityTokens['--lobe-density-content-gap'];

const tableStyles = stylex.create({
  alert: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '8px',
    paddingInline: gap,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
    color: cssVar.colorError,
    backgroundColor: cssVar.colorErrorBg,
    backgroundImage: 'none',
  },
  chevron: {
    color: cssVar.colorTextQuaternary,
    transition: 'transform 0.15s ease',
  },
  chevronOpen: {
    transform: 'rotate(90deg)',
  },
  critical: {
    color: cssVar.colorError,
  },
  group: {
    position: 'sticky',
    zIndex: 1,
    insetBlockStart: 0,
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    height: '30px',
    paddingInline: gap,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  head: {
    display: 'grid',
    gap: '8px',
    alignItems: 'center',
    height: '28px',
    paddingInline: gap,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '11px',
    color: cssVar.colorTextTertiary,
  },
  headLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: cssVar.colorTextTertiary,
  },
  headNum: {
    textAlign: 'end',
  },
  label: {
    overflow: 'hidden',
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    minWidth: 0,
    fontSize: '13px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  num: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextSecondary,
    textAlign: 'end',
  },
  proc: {
    display: 'grid',
    gap: '8px',
    alignItems: 'center',
    height: '26px',
    paddingInline: gap,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '11.5px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  procName: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  row: {
    cursor: 'pointer',
    display: 'grid',
    gap: '8px',
    alignItems: 'center',
    height: '36px',
    paddingInline: gap,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  // The row's :hover outranked this in the merged emotion class, so a hovered
  // selected row still shows the hover fill.
  selected: {
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
  stale: {
    opacity: 0.55,
  },
  warning: {
    color: cssVar.colorWarning,
  },
});

export function TopicTitle({ id }: { id: string }) {
  const { t } = useTranslation('chat');
  const title = useChatStore(() => topicName(id));
  const useFetchTopicDetail = useChatStore((s) => s.useFetchTopicDetail);
  useFetchTopicDetail(title ? undefined : id);
  return title || t('backgroundActivity.topic');
}

function ActivityRows({ activity, selected }: { activity: Activity; selected: boolean }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(selected);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    setOpen(true);
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const alert = activity.severity !== 'normal';
  const tone = activity.severity === 'critical' ? tableStyles.critical : tableStyles.warning;
  return (
    <>
      <div
        aria-expanded={open}
        ref={ref}
        role={'button'}
        {...sx(tableStyles.row, selected && tableStyles.selected, { gridTemplateColumns: GRID })}
        tabIndex={0}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen(!open);
          }
        }}
      >
        <Icon
          className={stylex.props(tableStyles.chevron, open && tableStyles.chevronOpen).className}
          icon={ChevronRightIcon}
          size={ICON_SIZE.xs}
        />
        <span title={activity.label} {...stylex.props(tableStyles.label)}>
          {alert && <Icon className={stylex.props(tone).className} icon={TriangleAlertIcon} />}
          {activity.label}
        </span>
        <span {...stylex.props(tableStyles.num)}>
          {t('backgroundActivity.processCount', { count: activity.processes.length })}
        </span>
        <span {...stylex.props(tableStyles.num, alert && tone)}>
          {formatMemory(activity.memoryMB)}
        </span>
        <span {...stylex.props(tableStyles.num)}>{formatCpu(activity.cpuPercent)}</span>
        <StopButton rootId={activity.rootId} />
      </div>
      {open &&
        processTree(activity.processes).map(({ depth, row }) => (
          <div key={row.id} {...sx(tableStyles.proc, { gridTemplateColumns: GRID })}>
            <span />
            <span {...sx(tableStyles.procName, { paddingInlineStart: depth * 14 })}>
              {depth > 0 && '└ '}
              {row.name}
            </span>
            <span {...stylex.props(tableStyles.num)}>{row.pid}</span>
            <span {...stylex.props(tableStyles.num)}>{formatMemory(row.memoryMB)}</span>
            <span {...stylex.props(tableStyles.num)}>{formatCpu(row.cpuPercent)}</span>
            <span />
          </div>
        ))}
    </>
  );
}

export default function ActivityTable() {
  const { t } = useTranslation('chat');
  const state = useActivities();
  if (!state.loaded)
    return (
      <Flexbox padding={12}>
        <Skeleton.Text rows={3} />
      </Flexbox>
    );
  const groups = [...new Set(state.activities.map((row) => row.topicId))].sort(
    (a, b) => Number(a === undefined) - Number(b === undefined),
  );
  return (
    <Flexbox>
      {state.error && (
        <div role={'alert'} {...stylex.props(tableStyles.alert)}>
          <Icon icon={TriangleAlertIcon} />
          <Flexbox flex={1}>{t('backgroundActivity.unavailable')}</Flexbox>
          <Button
            icon={<Icon icon={RefreshCwIcon} />}
            size={'small'}
            onClick={() => void refreshActivities()}
          >
            {t('backgroundActivity.retry')}
          </Button>
        </div>
      )}
      {state.activities.length === 0 ? (
        !state.error && (
          <Empty
            description={t('backgroundActivity.emptyDesc')}
            icon={CpuIcon}
            style={{ paddingBlock: 32 }}
            title={t('backgroundActivity.empty')}
          />
        )
      ) : (
        <div {...stylex.props(Boolean(state.error) && tableStyles.stale)}>
          <div {...sx(tableStyles.head, { gridTemplateColumns: GRID })}>
            <span />
            <span {...stylex.props(tableStyles.headLabel)}>
              {t('backgroundActivity.title')} · {state.activities.length}
            </span>
            <span />
            <span {...stylex.props(tableStyles.headNum)}>{t('backgroundActivity.memory')}</span>
            <span {...stylex.props(tableStyles.headNum)}>{t('backgroundActivity.cpu')}</span>
            <span />
          </div>
          {groups.map((group) => (
            <div key={group ?? 'shared'}>
              <div {...stylex.props(tableStyles.group)}>
                <Icon icon={group ? MessageSquareIcon : CpuIcon} />
                {group ? <TopicTitle id={group} /> : t('backgroundActivity.shared')}
              </div>
              {state.activities
                .filter((row) => row.topicId === group)
                .map((activity) => (
                  <ActivityRows
                    activity={activity}
                    key={activity.rootId}
                    selected={state.selected === activity.rootId}
                  />
                ))}
            </div>
          ))}
        </div>
      )}
    </Flexbox>
  );
}
