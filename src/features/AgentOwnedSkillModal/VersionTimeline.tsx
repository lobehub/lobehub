'use client';

import { Center, Empty, Flexbox, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { HistoryIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AgentOwnedSkillDetail } from '@/services/skill';

dayjs.extend(relativeTime);

const styles = stylex.create({
  axis: {
    alignItems: 'center',
    alignSelf: 'stretch',
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    width: 9,
  },
  dot: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorTextQuaternary,
    borderRadius: '50%',
    borderStyle: 'solid',
    borderWidth: 2,
    boxSizing: 'border-box',
    flexShrink: 0,
    height: 9,
    width: 9,
  },
  dotCurrent: {
    borderColor: cssVar.colorPrimary,
  },
  hidden: {
    visibility: 'hidden',
  },
  lineHead: {
    backgroundColor: cssVar.colorBorderSecondary,
    flexShrink: 0,
    height: 8,
    width: 1,
  },
  lineTail: {
    backgroundColor: cssVar.colorBorderSecondary,
    flexGrow: 1,
    width: 1,
  },
  time: {
    flexShrink: 0,
    paddingBlockStart: 3,
    textAlign: 'end',
    width: 128,
  },
});

/** A skill's published versions, newest first: when on the left, which version and why on the right. */
const VersionTimeline = memo<{ skill: AgentOwnedSkillDetail }>(({ skill }) => {
  const { t } = useTranslation('chat');
  const { versions } = skill;

  if (versions.length === 0)
    return (
      <Center flex={1} paddingBlock={24}>
        <Empty description={t('agentOwnedSkill.versions.empty')} icon={HistoryIcon} />
      </Center>
    );

  return (
    <Flexbox flex={1} paddingBlock={16} paddingInline={24} style={{ overflowY: 'auto' }}>
      {versions.map((version, index) => {
        const current = version.version === skill.latestVersion;
        const createdAt = dayjs(version.createdAt);
        const first = index === 0;
        const last = index === versions.length - 1;

        return (
          <Flexbox horizontal gap={16} key={version.id}>
            <Text
              className={stylex.props(styles.time).className}
              fontSize={12}
              title={createdAt.format('YYYY-MM-DD HH:mm:ss')}
              type={'secondary'}
            >
              {createdAt.fromNow()}
            </Text>
            <div {...stylex.props(styles.axis)}>
              <span {...stylex.props(styles.lineHead, first && styles.hidden)} />
              <span {...stylex.props(styles.dot, current && styles.dotCurrent)} />
              <span {...stylex.props(styles.lineTail, last && styles.hidden)} />
            </div>
            <Flexbox flex={1} gap={6} paddingBlock={'2px 20px'} style={{ minWidth: 0 }}>
              <Flexbox horizontal align={'center'} gap={6}>
                <Tag size={'small'}>{`v${version.version}`}</Tag>
                {current && (
                  <Tag color={'processing'} size={'small'}>
                    {t('agentOwnedSkill.versions.current')}
                  </Tag>
                )}
              </Flexbox>
              <Text type={version.note ? undefined : 'secondary'}>
                {version.note || t('agentOwnedSkill.versions.noNote')}
              </Text>
            </Flexbox>
          </Flexbox>
        );
      })}
    </Flexbox>
  );
});

VersionTimeline.displayName = 'AgentOwnedSkillVersionTimeline';

export default VersionTimeline;
