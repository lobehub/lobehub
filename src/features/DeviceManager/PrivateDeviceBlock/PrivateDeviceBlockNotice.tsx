'use client';

import { Alert, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { ArrowUpRightIcon, GlobeIcon, LockIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { PrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { getPrivateDeviceBlockActions } from './blockActions';
import { usePublishDeviceToWorkspace } from './usePublishDeviceToWorkspace';

export interface PrivateDeviceBlockNoticeProps {
  agentId: string;
  agentName: string;
  block: PrivateDeviceBlock;
  deviceId: string;
  deviceName: string;
  isEnroller: boolean;
  onBeforePublish?: () => void;
  onLeave?: () => void;
  onPublished?: () => void;
  variant: 'alert' | 'popover';
}

export const PrivateDeviceBlockNotice = ({
  agentId,
  agentName,
  block,
  deviceId,
  deviceName,
  isEnroller,
  onBeforePublish,
  onLeave,
  onPublished,
  variant,
}: PrivateDeviceBlockNoticeProps) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const publishDevice = usePublishDeviceToWorkspace();
  const actions = getPrivateDeviceBlockActions({ block, isEnroller });

  const title = t('devices.privateBlock.title', { agent: agentName });
  const description = t(
    block === 'fixed' ? 'devices.privateBlock.fixedDesc' : 'devices.privateBlock.publicAgentDesc',
    { agent: agentName, device: deviceName },
  );

  const actionBar = actions.length > 0 && (
    <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
      {actions.includes('publish') && (
        <Button
          icon={<Icon icon={GlobeIcon} />}
          size={'small'}
          onClick={() => {
            onBeforePublish?.();
            publishDevice(deviceId, onPublished);
          }}
        >
          {t('devices.visibility.publish')}
        </Button>
      )}
      {actions.includes('letMembersChoose') && (
        <Button
          icon={<Icon icon={ArrowUpRightIcon} />}
          iconPosition={'end'}
          size={'small'}
          variant={'text'}
          onClick={() => {
            onLeave?.();
            navigate(`/agent/${agentId}/permission`);
          }}
        >
          {t('devices.privateBlock.letMembersChoose')}
        </Button>
      )}
    </Flexbox>
  );

  if (variant === 'alert') {
    return (
      <Alert
        showIcon
        icon={LockIcon}
        title={title}
        type={'warning'}
        description={
          <Flexbox gap={10}>
            <span>{description}</span>
            {actionBar}
          </Flexbox>
        }
      />
    );
  }

  return (
    <Flexbox gap={6} style={{ maxWidth: 320 }}>
      <Flexbox horizontal align={'center'} gap={6}>
        <Icon icon={LockIcon} />
        <Text fontSize={13} weight={600}>
          {title}
        </Text>
      </Flexbox>
      <Text fontSize={12} style={{ lineHeight: 1.6 }} type={'secondary'}>
        {description}
      </Text>
      {actionBar && <div style={{ marginBlockStart: 6 }}>{actionBar}</div>}
    </Flexbox>
  );
};
