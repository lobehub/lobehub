'use client';

import type { InboundWebhookPlanLimit } from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { WebhookIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import WebhookPlanUpgrade from '@/business/client/features/WebhookPlanUpgrade';

import { planLimitTitle } from './planLimit';

const styles = stylex.create({
  icon: { flexShrink: 0, color: cssVar.colorTextSecondary },
  // Same frame as the neutral readiness notice on this page.
  notice: {
    paddingBlock: 10,
    paddingInline: 14,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

/** Above the existing webhooks: why no more can be created, and the way out. They keep working. */
const PlanLimitNotice = ({ planLimit }: { planLimit: InboundWebhookPlanLimit }) => {
  const { t } = useTranslation('agent');

  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.notice).className}
      gap={12}
      justify={'space-between'}
      wrap={'wrap'}
    >
      <Flexbox horizontal align={'center'} flex={1} gap={10} style={{ minWidth: 200 }}>
        <Icon className={stylex.props(styles.icon).className} icon={WebhookIcon} />
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          <Text fontSize={13} weight={500}>
            {planLimitTitle(t, planLimit)}
          </Text>
          <Text fontSize={12} type={'secondary'}>
            {t(
              planLimit.code === 'plan_unavailable'
                ? 'webhook.planLimit.unavailableExisting'
                : 'webhook.planLimit.reachedHint',
            )}
          </Text>
        </Flexbox>
      </Flexbox>
      <WebhookPlanUpgrade code={planLimit.code} />
    </Flexbox>
  );
};

export default PlanLimitNotice;
