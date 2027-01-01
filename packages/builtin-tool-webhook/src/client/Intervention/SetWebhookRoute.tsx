'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import type { SetWebhookRouteArgs } from '../../types';
import { useWebhookTarget } from '../components/useWebhookTarget';
import { Row, useDestinationLabel } from './shared';

/** Approval card for attaching or updating a Layer 2 Channel route on an existing webhook. */
const SetWebhookRouteIntervention = ({ args }: BuiltinInterventionProps<SetWebhookRouteArgs>) => {
  const { t } = useTranslation('plugin');
  const { t: tAgent } = useTranslation('agent');
  const destination = useDestinationLabel(false);
  const { data: target } = useWebhookTarget(args?.webhookId);
  const enabled = args?.enabled ?? true;

  return (
    <Flexbox gap={4} paddingBlock={4}>
      <Flexbox paddingBlock={'0 8px'}>
        <Text weight={500}>{target?.name?.trim() || tAgent('webhook.defaultName')}</Text>
      </Flexbox>
      <Row label={t('builtins.builtin-webhook.intervention.routeTarget')}>
        {destination(args?.target ?? 'channel')}
      </Row>
      {args?.condition && (
        <Row label={t('builtins.builtin-webhook.intervention.routeRule')}>{args.condition}</Row>
      )}
      {args?.fallback && (
        <Row label={t('builtins.builtin-webhook.intervention.routeRule')}>
          {tAgent('webhook.route.mode.fallback')}
        </Row>
      )}
      {args?.instructions && (
        <Row label={t('builtins.builtin-webhook.intervention.routeRule')}>{args.instructions}</Row>
      )}
      {args?.enabled !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.state')}>
          {t(
            enabled
              ? 'builtins.builtin-webhook.intervention.on'
              : 'builtins.builtin-webhook.intervention.off',
          )}
        </Row>
      )}
    </Flexbox>
  );
};

export default SetWebhookRouteIntervention;
