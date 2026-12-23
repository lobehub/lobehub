import { isOptInMcpConnector } from '@lobechat/const';
import { getConnectorMode, upsertConnectorEnabled } from '@lobechat/types';
import { Switch } from '@lobehub/ui';
import { LinkIcon } from 'lucide-react';
import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { useToolStore } from '@/store/tool';
import { connectorSelectors } from '@/store/tool/slices/connector';

import { useStore } from '../store';

const AgentConnectors = memo(() => {
  const { t } = useTranslation('setting');

  const [agentId, agentPlugins, chatConfig, setAgentConfig] = useStore((s) => [
    s.id,
    s.config.plugins,
    s.config.chatConfig,
    s.setAgentConfig,
  ]);
  const agentCreatedAt = useAgentStore((s) =>
    agentId ? s.agentMap?.[agentId]?.createdAt : undefined,
  );

  const connectors = useToolStore(connectorSelectors.connectorList);
  const fetchConnectors = useToolStore((s) => s.fetchConnectors);
  const isInit = useToolStore((s) => s.isConnectorsInit);

  useEffect(() => {
    if (!isInit) fetchConnectors();
  }, [isInit, fetchConnectors]);

  if (connectors.length === 0) {
    return (
      <div
        style={{ color: 'var(--lobe-colors-neutral-500)', padding: '24px 0', textAlign: 'center' }}
      >
        {t('agentConnectors.empty', 'No connectors connected yet. Go to Connectors to add one.')}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {connectors.map((connector) => {
        const isConnected = connector.isEnabled && connector.status === 'connected';
        const isEnabled =
          getConnectorMode(
            agentPlugins,
            connector.identifier,
            chatConfig,
            isOptInMcpConnector(connector, agentCreatedAt),
          ) === 'auto';
        const enabledCount = connector.tools.filter((t) => t.permission !== 'disabled').length;

        return (
          <div
            key={connector.id}
            style={{
              alignItems: 'center',
              borderRadius: 8,
              display: 'flex',
              gap: 10,
              padding: '10px 12px',
            }}
          >
            <LinkIcon size="1em" style={{ flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 500 }}>{connector.name}</div>
              <div style={{ color: 'var(--lobe-colors-neutral-500)', fontSize: 12 }}>
                {t('agentConnectors.toolCount', '{{count}} tools', { count: enabledCount })}
              </div>
            </div>
            <Switch
              checked={isConnected && isEnabled}
              disabled={!isConnected}
              size="small"
              onChange={() =>
                setAgentConfig({
                  plugins: upsertConnectorEnabled(agentPlugins, connector.identifier, !isEnabled),
                })
              }
            />
          </div>
        );
      })}
    </div>
  );
});

AgentConnectors.displayName = 'AgentConnectors';

export default AgentConnectors;
