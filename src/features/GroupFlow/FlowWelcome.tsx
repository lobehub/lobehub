import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ConversationContext } from '@lobechat/types';
import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { ChevronRightIcon } from 'lucide-react';
import { Fragment, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import FlowAvatar, { FlowAvatars, useFlowPersonName } from './FlowAvatar';
import { flowPeople } from './Panel/FlowTab';
import { useGroupPanelStore } from './store';

const styles = stylex.create({
  chip: {
    height: '32px',
    paddingInline: '8px',
    borderRadius: '8px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  flow: {
    padding: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '10px',
  },
  root: { width: 'min(100%, 640px)' },
  step: {
    cursor: 'pointer',
    backgroundColor: {
      'default': cssVar.colorFillQuaternary,
      ':hover': cssVar.colorFillTertiary,
    },
  },
});

/** A new topic of a group: who is here, and what will happen when you say something. */
const FlowWelcome = memo<{ context: ConversationContext }>(({ context }) => {
  const { ready, t } = useTranslation('agentGroup');
  const groupId = context.groupId ?? '';
  const members = useAgentGroupStore(agentGroupByIdSelectors.groupMembers(groupId), isEqual);
  const steps = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(groupId)(s)?.config?.flow?.steps,
  );
  const getName = useFlowPersonName(groupId);
  const openStep = useGroupPanelStore((s) => s.openStep);
  const openSettings = useGroupPanelStore((s) => s.openSettings);

  if (!ready) return null;

  if (steps?.length)
    return (
      <Flexbox data-testid={'flow-welcome'} gap={10} {...stylex.props(styles.root, styles.flow)}>
        <Text fontSize={12} type={'secondary'}>
          {t('welcome.next')}
        </Text>
        <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
          {steps.map((step, index) => (
            <Fragment key={step.id}>
              {index > 0 && (
                <Icon
                  color={cssVar.colorTextQuaternary}
                  icon={ChevronRightIcon}
                  size={ICON_SIZE.sm}
                />
              )}
              <Flexbox
                horizontal
                align={'center'}
                gap={6}
                onClick={() => openStep(step.id)}
                {...stylex.props(styles.chip, styles.step)}
              >
                <FlowAvatars
                  agentIds={flowPeople(step, context.agentId)}
                  groupId={groupId}
                  size={18}
                />
                <Text fontSize={13}>{step.title}</Text>
              </Flexbox>
            </Fragment>
          ))}
        </Flexbox>
      </Flexbox>
    );

  return (
    <Flexbox data-testid={'flow-welcome'} gap={10} {...stylex.props(styles.root)}>
      <Text fontSize={16} weight={500}>
        {t('welcome.title')}
      </Text>
      <Text type={'secondary'}>{t('welcome.desc')}</Text>
      {members.length > 0 ? (
        <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
          {members.map((member) => (
            <Flexbox
              horizontal
              align={'center'}
              gap={6}
              key={member.id}
              {...stylex.props(styles.chip)}
            >
              <FlowAvatar agentId={member.id} groupId={groupId} size={18} />
              <Text fontSize={13}>{getName(member.id)}</Text>
            </Flexbox>
          ))}
        </Flexbox>
      ) : (
        <Flexbox horizontal>
          <Button variant={'secondary'} onClick={openSettings}>
            {t('welcome.addMembers')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
});

FlowWelcome.displayName = 'GroupFlowWelcome';

export default FlowWelcome;
