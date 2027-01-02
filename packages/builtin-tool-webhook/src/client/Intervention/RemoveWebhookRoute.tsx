'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import type { RemoveWebhookRouteArgs } from '../../types';
import { useWebhookTarget } from '../components/useWebhookTarget';
import { Row, useDestinationLabel } from './shared';

/** Approval card for removing a Layer 2 Channel route from a webhook. */
const RemoveWebhookRouteIntervention = ({
  args,
}: BuiltinInterventionProps<RemoveWebhookRouteArgs>) => {
  const { t } = useTranslation('plugin');
  const { t: tAgent } = useTranslation('agent');
  const destination = useDestinationLabel(false);
  const { data: target } = useWebhookTarget(args?.webhookId);

  return (
    <Flexbox gap={4} paddingBlock={4}>
      <Flexbox paddingBlock={'0 8px'}>
        <Text weight={500}>{target?.name?.trim() || tAgent('webhook.defaultName')}</Text>
      </Flexbox>
      <Row label={t('builtins.builtin-webhook.intervention.routeTarget')}>
        {args?.branchId || args?.routeId || destination(args?.target ?? 'channel')}
      </Row>
      <Text style={{ fontSize: 12 }} type={'secondary'}>
        {t('builtins.builtin-webhook.intervention.routeRemoveDesc')}
      </Text>
    </Flexbox>
  );
};

export default RemoveWebhookRouteIntervention;
