import { COMPOSIO_APP_TYPES } from '@lobechat/const';
import { Avatar, confirmModal, Flexbox, Tag } from '@lobehub/ui';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDisconnectAccountsNote } from '@/features/Settings/skill/features/useDisconnectAccountsNote';
import { useToolStore } from '@/store/tool';
import { type ComposioServer } from '@/store/tool/slices/composioStore';

interface ComposioAuthItemProps {
  server: ComposioServer;
}

const ComposioAuthItem = memo<ComposioAuthItemProps>(({ server }) => {
  const { t } = useTranslation('auth');
  const [isRevoking, setIsRevoking] = useState(false);
  // The tag hides itself when its close button is clicked, which only asks to
  // confirm here: a new one takes its place until the connection is gone
  const [closeClicks, setCloseClicks] = useState(0);

  const removeComposioConnection = useToolStore((s) => s.removeComposioConnection);

  // How many accounts go is read from the connectors, which nothing else on this
  // page loads: ask to confirm only once that is known
  const { error } = useToolStore((s) => s.useFetchConnectors)(true);
  const canRevoke = useToolStore((s) => s.isConnectorsInit) || !!error;
  const accountsNote = useDisconnectAccountsNote(server.identifier);

  // Get server type configuration (icons, etc.)
  const serverType = COMPOSIO_APP_TYPES.find((item) => item.identifier === server.identifier);

  // Handle deauthorization
  const handleRevoke = useCallback(() => {
    confirmModal({
      content: [accountsNote, t('profile.authorizations.revoke.description')]
        .filter(Boolean)
        .join(' '),
      okButtonProps: { danger: true },
      onOk: async () => {
        setIsRevoking(true);
        try {
          await removeComposioConnection(server.identifier);
        } finally {
          setIsRevoking(false);
        }
      },
      title: t('profile.authorizations.revoke.title', {
        name: serverType?.label || server.label,
      }),
    });
  }, [
    accountsNote,
    removeComposioConnection,
    server.identifier,
    server.label,
    serverType?.label,
    t,
  ]);

  // Render icon
  const renderIcon = () => {
    if (!serverType) return null;

    if (typeof serverType.icon === 'string') {
      return <Avatar avatar={serverType.icon} size={16} />;
    }

    const IconComponent = serverType.icon;
    return <IconComponent size="1em" />;
  };

  return (
    <Tag
      closable={canRevoke}
      key={closeClicks}
      onClose={() => {
        setCloseClicks((count) => count + 1);
        handleRevoke();
      }}
    >
      <Flexbox horizontal align="center" gap={4} style={{ opacity: isRevoking ? 0.5 : 1 }}>
        {renderIcon()}
        {serverType?.label || server.label}
      </Flexbox>
    </Tag>
  );
});

interface ComposioAuthorizationListProps {
  servers: ComposioServer[];
}

export const ComposioAuthorizationList = memo<ComposioAuthorizationListProps>(({ servers }) => {
  return (
    <Flexbox horizontal gap={8} wrap="wrap">
      {servers.map((server) => (
        <ComposioAuthItem key={server.identifier} server={server} />
      ))}
    </Flexbox>
  );
});

export default ComposioAuthorizationList;
