'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { migrationPromptKey, migrationPromptValues } from '../../integrationPrompt';
import { confirmIssuerMigrated } from '../confirmIssuerMigrated';
import { useIntegrationEndpoints } from './IntegrationCard';
import PromptBlock from './PromptBlock';
import SectionCard from './SectionCard';

const styles = stylex.create({
  title: { fontSize: '13px', fontWeight: 500 },
});

interface MigrationCardProps {
  applicationType?: string | null;
  canEdit: boolean;
  clientId: string;
  issuer?: string;
  name: string;
  nextIssuer: string;
  onMigrated: () => Promise<void>;
}

/**
 * Moves an app from before to the issuer that new apps get: a prompt that makes
 * its project work with both, and then the owner's word that nothing uses the
 * old one any more.
 */
const MigrationCard: FC<MigrationCardProps> = ({
  applicationType,
  canEdit,
  clientId,
  issuer,
  name,
  nextIssuer,
  onMigrated,
}) => {
  const { t } = useTranslation('auth');
  const [pending, setPending] = useState(false);
  const isWeb = applicationType === 'web';
  const [{ url: oldIssuer }] = useIntegrationEndpoints(applicationType, issuer);
  const endpoints = useIntegrationEndpoints(applicationType, nextIssuer);

  const finish = async () => {
    setPending(true);
    try {
      await onMigrated();
    } finally {
      setPending(false);
    }
  };

  return (
    <SectionCard title={t('oauthApp.migration.title')}>
      <Text type={'secondary'}>
        {t('oauthApp.migration.desc', { issuer: nextIssuer, oldIssuer })}
      </Text>
      <PromptBlock
        description={t('oauthApp.migration.updateDesc')}
        title={t('oauthApp.migration.update')}
        prompt={t(
          migrationPromptKey(applicationType),
          migrationPromptValues(endpoints, { clientId, name, oldIssuer }),
        )}
      />
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Flexbox gap={2}>
          <span {...stylex.props(styles.title)}>{t('oauthApp.migration.finish')}</span>
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            {t(
              isWeb ? 'oauthApp.migration.finishDesc.web' : 'oauthApp.migration.finishDesc.device',
            )}
          </Text>
        </Flexbox>
        <Button
          disabled={!canEdit}
          loading={pending}
          style={{ flex: 'none' }}
          onClick={() => confirmIssuerMigrated({ isWeb, oldIssuer, onOk: finish })}
        >
          {t('oauthApp.migration.action')}
        </Button>
      </Flexbox>
    </SectionCard>
  );
};

export default MigrationCard;
