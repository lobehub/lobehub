import { Block, cssVar, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { ClockIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatIntervalLabel,
  formatScheduleDescription,
  formatTimezoneName,
} from '@/features/AgentTasks/AgentTaskDetail/scheduler/helpers';

interface TaskTriggerTagProps {
  automationMode?: 'heartbeat' | 'schedule' | null;
  heartbeatInterval?: number | null;
  mode?: 'inline' | 'tag';
  schedulePattern?: string | null;
  scheduleTimezone?: string | null;
}

const FLEX_MIN_WIDTH_0 = { minWidth: 0 };
const PILL_STYLE = { borderRadius: 24, minWidth: 0 };

const TaskTriggerTag = memo<TaskTriggerTagProps>(
  ({ automationMode, heartbeatInterval, mode = 'tag', schedulePattern, scheduleTimezone }) => {
    const { t, i18n } = useTranslation('chat');
    const data = useMemo<
      | {
          primary: string;
          secondary?: string;
          tooltip: string;
        }
      | undefined
    >(() => {
      // automationMode is the source of truth — DB may carry stale fields from
      // a previous mode (e.g. a heartbeat task that was once on a schedule).
      if (automationMode === 'schedule' && schedulePattern) {
        const primary = formatScheduleDescription(schedulePattern, t);
        const tzName = scheduleTimezone
          ? formatTimezoneName(scheduleTimezone, i18n.language)
          : undefined;
        return {
          primary,
          secondary: tzName,
          tooltip: tzName ? `${primary} · ${tzName}` : primary,
        };
      }

      if (automationMode === 'heartbeat' && heartbeatInterval && heartbeatInterval > 0) {
        const every = t('taskSchedule.tag.every', {
          interval: formatIntervalLabel(heartbeatInterval, t),
        });
        return {
          primary: every,
          tooltip: t('taskSchedule.tag.heartbeat', { every }),
        };
      }

      return undefined;
    }, [automationMode, heartbeatInterval, schedulePattern, scheduleTimezone, t, i18n.language]);

    if (mode === 'inline') {
      // Single-line row regardless of mode/content length — long primaries
      // (e.g. "Every Mon/Tue/Wed/Thu/Fri/Sat at HH:MM") used to wrap to two
      // lines and shift the rows below. Tooltip still surfaces the full text
      // plus timezone on hover, so no information is lost.
      return (
        <Tooltip title={data?.tooltip}>
          <Flexbox horizontal align="center" gap={8} style={FLEX_MIN_WIDTH_0}>
            <Icon color={cssVar.colorTextTertiary} icon={ClockIcon} size={16} />
            <Text
              ellipsis
              weight={data ? 500 : undefined}
              style={{
                color: data ? undefined : cssVar.colorTextTertiary,
                fontSize: 'inherit',
                ...FLEX_MIN_WIDTH_0,
              }}
            >
              {data?.primary ?? t('taskSchedule.tag.add')}
            </Text>
          </Flexbox>
        </Tooltip>
      );
    }

    if (!data) return null;

    // Pill height (24px) only fits one line — drop the timezone here; the
    // tooltip surfaces it on hover.
    return (
      <Tooltip title={data.tooltip}>
        <Block
          horizontal
          align={'center'}
          gap={4}
          height={24}
          paddingInline={'4px 8px'}
          style={PILL_STYLE}
          variant={'outlined'}
        >
          <Icon color={cssVar.colorTextDescription} icon={ClockIcon} size={16} />
          <Text ellipsis fontSize={12} style={FLEX_MIN_WIDTH_0} type={'secondary'}>
            {data.primary}
          </Text>
        </Block>
      </Tooltip>
    );
  },
);

export default TaskTriggerTag;
