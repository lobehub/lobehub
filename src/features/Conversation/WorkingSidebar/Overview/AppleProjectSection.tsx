import { Button, Flexbox } from '@lobehub/ui';
import { SmartphoneIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { detectAppleProject } from '@/features/DeviceStreaming/appleProject';
import { useRemoteView } from '@/features/DeviceStreaming/useRemoteView';
import { useClientDataSWR } from '@/libs/swr';
import { projectFileService } from '@/services/projectFile';

import { OverviewRow } from './OverviewRow';
import { SectionHeader } from './SectionHeader';
import { sectionProps } from './sectionStyles';
import { useBoundDevice } from './useBoundDevice';

interface AppleProjectSectionProps {
  active: boolean;
  deviceId: string;
  workingDirectory: string;
}

/**
 * When the topic works on an iOS app on another Mac that can be streamed, offers its Simulator in
 * the Portal beside the conversation, so the agent's runs can be watched and tapped through.
 */
const AppleProjectSection = memo<AppleProjectSectionProps>(
  ({ active, deviceId, workingDirectory }) => {
    const { t } = useTranslation('device');
    const bound = useBoundDevice(deviceId, active);
    const remoteView = useRemoteView(bound.status === 'ready' ? bound.device : undefined);

    const { data: project } = useClientDataSWR(
      active && remoteView.visible ? ['overview-apple-project', deviceId, workingDirectory] : null,
      async () => {
        const listing = await projectFileService.listProjectDirectory({
          deviceId,
          relativePath: '',
          root: workingDirectory,
        });
        return listing ? (detectAppleProject(listing.entries) ?? null) : null;
      },
      { revalidateOnFocus: false },
    );

    if (!remoteView.visible || !project) return null;

    return (
      <Flexbox {...sectionProps()}>
        <SectionHeader title={t('streaming.project.title')} />
        <OverviewRow
          icon={SmartphoneIcon}
          title={workingDirectory}
          trailing={t(`streaming.project.kind.${project.kind}`)}
          value={project.name}
        />
        <Button block size={'small'} type={'primary'} onClick={remoteView.openInPortal}>
          {t('streaming.project.openInPortal')}
        </Button>
      </Flexbox>
    );
  },
);

AppleProjectSection.displayName = 'OverviewAppleProjectSection';

export default AppleProjectSection;
