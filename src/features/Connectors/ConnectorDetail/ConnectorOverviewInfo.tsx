import { getComposioAppByIdentifier, getLobehubSkillProviderById } from '@lobechat/const';
import { Avatar, Flexbox, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ConnectorSourceType, ConnectorStatus } from '@/database/schemas';
import { useLobehubSkillScope } from '@/features/Settings/skill/features/useLobehubSkillScope';
import { useToolStore } from '@/store/tool';
import type { ConnectorWithTools } from '@/store/tool/slices/connector/types';
import { lobehubSkillStoreSelectors } from '@/store/tool/slices/lobehubSkillStore/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { isCliConnectorRow } from '../FeishuCliConnect/flow';

// A quiet key–value list: labels in a fixed column, no boxes or row rules.
const styles = stylex.create({
  label: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    fontSize: densityTokens['--lobe-density-font-size'],
    width: 160,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
  },
  row: {
    minHeight: 40,
  },
});

type ConnectorKind = 'agent' | 'builtin' | 'community' | 'custom' | 'oauth';

export const getConnectorKind = (
  connector: Pick<ConnectorWithTools, 'agentId' | 'identifier' | 'sourceType'>,
): ConnectorKind => {
  if (connector.agentId) return 'agent';
  if (connector.sourceType === ConnectorSourceType.builtin) return 'builtin';
  if (connector.sourceType === ConnectorSourceType.custom) return 'custom';
  // Marketplace rows also back plain community plugins; only Composio / LobeHub
  // providers authorize through OAuth.
  const isOAuth =
    !!getComposioAppByIdentifier(connector.identifier) ||
    !!getLobehubSkillProviderById(connector.identifier);
  return isOAuth ? 'oauth' : 'community';
};

const Row = ({ children, label }: { children: ReactNode; label: string }) => (
  <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.row)}>
    <span {...stylex.props(styles.label)}>{label}</span>
    <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
      {children}
    </Flexbox>
  </Flexbox>
);

/**
 * Who authorized the connector, as the overview names it. A LobeHub Skill
 * connection is held on Market, not by the connector row: inside a workspace it
 * is the workspace's own grant or a member's personal authorization it
 * borrows, so the row's creator (often the viewer) would be wrong. Name the
 * borrowed member, and nobody for the workspace's own grant.
 */
const useConnectorAuthorizer = (
  connector: ConnectorWithTools,
): { avatar?: string | null; name?: string | null } => {
  const isLobehubSkill = !!getLobehubSkillProviderById(connector.identifier);
  const server = useToolStore(
    lobehubSkillStoreSelectors.getServerByIdentifier(connector.identifier),
  );
  const workspaceId = useActiveWorkspaceId();
  const scope = useLobehubSkillScope(
    isLobehubSkill ? server : undefined,
    connector.name || connector.identifier,
  );

  if (!isLobehubSkill) {
    return { avatar: connector.authorizedByAvatar, name: connector.authorizedByName };
  }
  if (scope.sourceName) return { name: scope.sourceName };
  if (workspaceId) return {};
  return { avatar: connector.authorizedByAvatar, name: connector.authorizedByName };
};

interface ConnectorOverviewInfoProps {
  connector: ConnectorWithTools;
}

/**
 * Overview facts of a connector: whether it is authorized and, for a single
 * credential, who authorized it. The kind of object sits under the page title;
 * tool permissions live in the Tools tab.
 */
const ConnectorOverviewInfo = memo<ConnectorOverviewInfoProps>(({ connector }) => {
  const { t } = useTranslation('tool');

  const authorizer = useConnectorAuthorizer(connector);
  const kind = getConnectorKind(connector);
  const isBuiltin = kind === 'builtin';
  const isCli = isCliConnectorRow(connector);
  // Bundled tools have no library authorization or installation status.
  if (isBuiltin && !isCli) return null;

  const status = // Disconnect only clears `isEnabled` and leaves the stored status (connected
    // or error) behind, so a disabled connector reads not connected first.
    !connector.isEnabled
      ? { label: t('connector.notConnected') }
      : connector.status === ConnectorStatus.connected
        ? { color: 'success' as const, label: t('connector.connected') }
        : connector.status === ConnectorStatus.error
          ? {
              color: 'error' as const,
              // A CLI connector's grant can only expire: Feishu refused the refresh.
              label: isCli ? t('connector.feishuCli.expiredTag') : t('connector.authError'),
            }
          : { label: t('connector.notConnected') };

  // An OAuth connector is authorized per account, and each account names its
  // own authorizer under Accounts. A connector-wide "Authorized by" would name
  // only the creator — even before anyone has authorized an account.
  const showAuthorizer =
    !!authorizer.name && connector.authKind !== 'oauth2' && !connector.links?.length;

  return (
    <div {...stylex.props(styles.list)}>
      <Row label={t('connector.overview.status')}>
        <Tag color={status.color}>{status.label}</Tag>
      </Row>
      {showAuthorizer && (
        <Row label={t('connector.overview.authorizedBy')}>
          {authorizer.avatar && <Avatar avatar={authorizer.avatar} shape={'circle'} size={20} />}
          <Text ellipsis>{authorizer.name}</Text>
        </Row>
      )}
    </div>
  );
});

ConnectorOverviewInfo.displayName = 'ConnectorOverviewInfo';

export default ConnectorOverviewInfo;
