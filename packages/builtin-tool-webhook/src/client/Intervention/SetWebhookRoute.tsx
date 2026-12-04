'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import type { SetWebhookRouteArgs } from '../../types';
import { useWebhookTarget } from '../components/useWebhookTarget';
import { NoApprovalWarning, Row, useDestinationLabel } from './shared';

/** Approval card for attaching or updating a Layer 2 Channel route on an existing webhook. */
const SetWebhookRouteIntervention = ({ args }: BuiltinInterventionProps<SetWebhookRouteArgs>) => {
  const { t } = useTranslation('plugin');
  const { t: tAgent } = useTranslation('agent');
  const destination = useDestinationLabel();
  const { data: target } = useWebhookTarget(args?.webhookId);
  const enabled = args?.enabled ?? true;

  return (
    <Flexbox gap={4} paddingBlock={4}>
      <Flexbox paddingBlock={'0 8px'}>
        <Text weight={500}>{target?.name?.trim() || tAgent('webhook.defaultName')}</Text>
      </Flexbox>
      <Row label={t('builtins.lobe-webhook.intervention.routeTarget')}>
        {destination(args?.target ?? 'channel')}
      </Row>
      {args?.instructions && (
        <Row label={t('builtins.lobe-webhook.intervention.routeRule')}>{args.instructions}</Row>
      )}
      {args?.enabled !== undefined && (
        <Row label={t('builtins.lobe-webhook.intervention.state')}>
          {t(
            enabled
              ? 'builtins.lobe-webhook.intervention.on'
              : 'builtins.lobe-webhook.intervention.off',
          )}
        </Row>
      )}
      {enabled && <NoApprovalWarning channel />}
    </Flexbox>
  );
};

export default SetWebhookRouteIntervention;
