import { CLI_CONNECTORS, type CliConnectorType } from '@lobechat/const';
import { Avatar, Icon } from '@lobehub/ui';
import { SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useFeishuCliConnection } from '@/features/Connectors/FeishuCliConnect';

import { SKILL_ICON_SIZE } from './constants';
import ToolItemDetailPopover from './ToolItemDetailPopover';

/** What a CLI connector row hands the picker's shared row builder. */
export interface CliConnectorItemInput {
  badge: ReactNode;
  icon: ReactNode;
  id: string;
  popoverContent: ReactNode;
  searchText: string;
  title: string;
}

/** The CLI connectors the user has connected; Feishu is personal, so read in any scope. */
export const useConnectedCliConnectors = (): CliConnectorType[] => {
  const feishu = useFeishuCliConnection();
  return useMemo(
    () =>
      CLI_CONNECTORS.filter(
        (connector) => connector.identifier === 'feishu' && feishu.state === 'connected',
      ),
    [feishu.state],
  );
};

/**
 * Rows for the CLI connectors the user connected (Feishu through `lark-cli`).
 * Like a GitHub or Notion connection, a connected one is on for every agent in
 * Agent mode and each agent can turn it off; the switch is the agent's
 * `plugins` entry, which the server reads before offering the CLI's skill or
 * handing the sandbox its credentials.
 */
export const useCliConnectorItems = <T,>(createItem: (input: CliConnectorItemInput) => T): T[] => {
  const { t } = useTranslation('setting');
  const connectors = useConnectedCliConnectors();

  return useMemo(
    () =>
      connectors.map((connector) => {
        const { icon, identifier } = connector;
        const title = t(`tools.cliConnectors.${identifier}.title` as any, {
          defaultValue: connector.label,
        });
        const description = t(`tools.cliConnectors.${identifier}.description` as any, {
          defaultValue: connector.description,
        });

        return createItem({
          badge: <Icon icon={SquareTerminal} size={ICON_SIZE.xs} />,
          icon: <Avatar avatar={icon} shape={'square'} size={SKILL_ICON_SIZE} />,
          id: identifier,
          popoverContent: (
            <ToolItemDetailPopover
              description={description}
              icon={<Avatar avatar={icon} shape={'square'} size={36} />}
              identifier={identifier}
              sourceLabel={connector.author}
              title={title}
            />
          ),
          searchText: `${title} ${connector.label} ${identifier}`,
          title,
        });
      }),
    [connectors, createItem, t],
  );
};
