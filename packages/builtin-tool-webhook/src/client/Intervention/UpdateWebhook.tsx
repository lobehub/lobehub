'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import type { UpdateWebhookArgs } from '../../types';
import { useWebhookTarget } from '../components/useWebhookTarget';
import { NoApprovalWarning, Row, useDestinationLabel } from './shared';

/**
 * Approval for changing a webhook: which one (read from the server, not the model), then only the
 * settings that change, then what saying yes allows when it turns on runs without approval.
 */
const UpdateWebhookIntervention = ({ args }: BuiltinInterventionProps<UpdateWebhookArgs>) => {
  const { t } = useTranslation('plugin');
  const { t: tAgent } = useTranslation('agent');
  const destination = useDestinationLabel();
  const { data: target } = useWebhookTarget(args?.webhookId);
  const onOff = (value: boolean) =>
    t(
      value
        ? 'builtins.builtin-webhook.intervention.on'
        : 'builtins.builtin-webhook.intervention.off',
    );

  return (
    <Flexbox gap={4} paddingBlock={4}>
      <Flexbox paddingBlock={'0 8px'}>
        <Text weight={500}>{target?.name?.trim() || tAgent('webhook.defaultName')}</Text>
      </Flexbox>
      {args?.name !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.name')}>{args.name}</Row>
      )}
      {args?.instructions !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.instructions')}>
          {args.instructions}
        </Row>
      )}
      {args?.topicMode !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.topicMode')}>
          {tAgent(args.topicMode === 'reuse' ? 'webhook.topicMode.reuse' : 'webhook.topicMode.new')}
        </Row>
      )}
      {args?.deliverTo !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.destination.label')}>
          {destination(args.deliverTo)}
        </Row>
      )}
      {args?.autoApprove !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.autoApprove')}>
          {onOff(args.autoApprove)}
        </Row>
      )}
      {args?.paused !== undefined && (
        <Row label={t('builtins.builtin-webhook.intervention.state')}>
          {t(
            args.paused
              ? 'builtins.builtin-webhook.intervention.pause'
              : 'builtins.builtin-webhook.intervention.resume',
          )}
        </Row>
      )}
      {args?.autoApprove && <NoApprovalWarning />}
    </Flexbox>
  );
};

export default UpdateWebhookIntervention;
