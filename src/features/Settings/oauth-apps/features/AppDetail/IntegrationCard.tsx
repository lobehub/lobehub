'use client';

import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppOrigin } from '@/hooks/useAppOrigin';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';

import { getIntegrationEndpoints, resolveIssuer } from '../../integrationEndpoints';
import { integrationPromptKey, integrationPromptValues } from '../../integrationPrompt';
import PromptBlock from './PromptBlock';
import SectionCard from './SectionCard';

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

  return (
    <SectionCard title={t('oauthApp.integration.title')}>
      <PromptBlock
        description={t('oauthApp.integration.oneClickDesc')}
        prompt={prompt}
        title={t('oauthApp.integration.oneClick')}
      />
    </SectionCard>
  );
};

export default IntegrationCard;
