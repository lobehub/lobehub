import * as stylex from '@stylexjs/stylex';
import { SmartphoneIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { findAppleProject } from '@/features/DeviceStreaming/appleProject';
import { useSimulatorPortal } from '@/features/DeviceStreaming/useSimulatorPortal';
import { useClientDataSWR } from '@/libs/swr';
import { projectFileService } from '@/services/projectFile';

import { ChevronRight, OverviewRow } from './OverviewRow';
import { useBoundDevice } from './useBoundDevice';

const styles = stylex.create({
  project: {
    overflow: 'hidden',
    maxWidth: '160px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface SimulatorRowProps {
  active: boolean;
  /** Another device the topic runs on; absent for this one. */
  deviceId?: string;
  workingDirectory: string;
}

/**
 * When the topic works on an iOS app on this Mac, or on another one that can be streamed, opens its
 * Simulator in the Portal beside the conversation, so the agent's runs can be watched and tapped
 * through.
 */
export const SimulatorRow = memo<SimulatorRowProps>(({ active, deviceId, workingDirectory }) => {
  const { t } = useTranslation('device');
  const bound = useBoundDevice(deviceId ?? '', active);
  const simulator = useSimulatorPortal({
    device: bound.status === 'ready' ? bound.device : undefined,
    isThisDevice: !deviceId,
  });

  const { data: project } = useClientDataSWR(
    active && simulator.visible
      ? ['overview-apple-project', deviceId ?? 'local', workingDirectory]
      : null,
    async () => {
      const name = await findAppleProject(async (relativePath) => {
        const listing = await projectFileService.listProjectDirectory({
          deviceId,
          relativePath,
          root: workingDirectory,
        });
        return listing?.entries;
      });
      return name ?? null;
    },
    { revalidateOnFocus: false },
  );

  if (!simulator.visible || !project) return null;

  return (
    <OverviewRow
      icon={SmartphoneIcon}
      title={t('streaming.simulator.desc')}
      value={t('streaming.simulator.title')}
      trailing={
        <>
          <span title={project} {...stylex.props(styles.project)}>
            {project}
          </span>
          <ChevronRight />
        </>
      }
      onClick={simulator.open}
    />
  );
});

SimulatorRow.displayName = 'OverviewSimulatorRow';
