'use client';

import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CopyIcon } from 'lucide-react';
import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppOrigin } from '@/hooks/useAppOrigin';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { getIntegrationEndpoints, resolveIssuer } from '../../integrationEndpoints';
import { integrationPromptKey, integrationPromptValues } from '../../integrationPrompt';
import SectionCard from './SectionCard';

const styles = stylex.create({
  prompt: {
    overflow: 'auto',
    maxHeight: '180px',
    paddingBlock: '10px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: cssVar.borderRadius,
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  subTitle: { fontSize: '13px', fontWeight: 500 },
});

interface IntegrationCardProps {
  applicationType?: string | null;
  clientId: string;
  issuer?: string;
  name: string;
}

/**
 * The endpoints of this deployment's OIDC provider for an app of the given
 * type: the app's own issuer, else the server's configured one (APP_URL), which also covers desktop and
 * reverse-proxied deployments; the app origin (the connected server on
 * desktop) is only a fallback for a server too old to send it.
 */
export const useIntegrationEndpoints = (applicationType?: string | null, appIssuer?: string) => {
  const configuredIssuer = useServerConfigStore(serverConfigSelectors.oidcIssuer);
  const appOrigin = useAppOrigin();
  const issuer = resolveIssuer(appIssuer ?? configuredIssuer, appOrigin);

  return useMemo(() => getIntegrationEndpoints(issuer, applicationType), [issuer, applicationType]);
};

/**
 * How to wire the app into a project: one prompt the developer pastes into a
 * coding agent, filled with this app's real client ID and endpoints. The raw
 * URLs for configuring a client by hand live on the Credentials tab
 * (`ManualSetupCard`).
 */
const IntegrationCard: FC<IntegrationCardProps> = ({ applicationType, clientId, issuer, name }) => {
  const { t } = useTranslation('auth');
  const endpoints = useIntegrationEndpoints(applicationType, issuer);

  const prompt = t(
    integrationPromptKey(applicationType),
    integrationPromptValues(endpoints, { clientId, name }),
  );

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(t('oauthApp.integration.promptCopied'));
    } catch {
      toast.error(t('oauthApp.copy.error'));
    }
  };

  return (
    <SectionCard title={t('oauthApp.integration.title')}>
      <Flexbox gap={12}>
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
          <Flexbox gap={2}>
            <span {...stylex.props(styles.subTitle)}>{t('oauthApp.integration.oneClick')}</span>
            <Text style={{ fontSize: 12 }} type={'secondary'}>
              {t('oauthApp.integration.oneClickDesc')}
            </Text>
          </Flexbox>
          <Button
            icon={<CopyIcon size="1em" />}
            style={{ flex: 'none' }}
            variant={'primary'}
            onClick={copyPrompt}
          >
            {t('oauthApp.integration.copyPrompt')}
          </Button>
        </Flexbox>
        <div {...stylex.props(styles.prompt)}>{prompt}</div>
      </Flexbox>
    </SectionCard>
  );
};

export default IntegrationCard;
