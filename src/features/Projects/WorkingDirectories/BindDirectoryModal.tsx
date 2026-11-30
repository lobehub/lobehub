import {
  Alert,
  Button,
  createModal,
  Flexbox,
  Icon,
  ModalFooter,
  Select,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { t } from 'i18next';
import { FolderIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { getDeviceIcon } from '@/features/DeviceManager/getDeviceIcon';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useCurrentProjectList, useProjectStore } from '@/store/project';
import { useProjectDirectoryStore, useProjectEnvironments } from '@/store/projectWorkingDirectory';

import { openCreateProjectModal } from '../CreateProjectModal';
import ProjectAvatar from '../ProjectAvatar';
import { openEnvironmentModal } from './EnvironmentModal';
import { useBindDirectory } from './useBindDirectory';

export interface BindDirectoryOptions {
  agentId?: string;
  deviceId: string;
  environmentId?: string;
  path: string;
  projectId?: string;
  repositoryUrl?: string;
  topicIds?: string[];
}
const CREATE = '__create__';
function BindDirectoryContent(options: BindDirectoryOptions) {
  const { t } = useTranslation('project');
  const { close } = useModalContext();
  const [environmentId, setEnvironmentId] = useState(options.environmentId ?? '');
  const [projectId, setProjectId] = useState(options.projectId ?? '');
  const name = options.path.split(/[\\/]/).findLast(Boolean) ?? '';
  const { pending, error, save: bindDirectory } = useBindDirectory(options, close);
  const projectSync = useProjectStore((s) => s.useFetchProjectList)();
  const projects = useCurrentProjectList();
  useDeviceStore((s) => s.useFetchDevices)(true);
  const devices = useDeviceStore(deviceSelectors.deviceList);
  const device = devices.find((d) => d.deviceId === options.deviceId);
  const deviceName = device?.friendlyName ?? options.deviceId;
  const environmentsRequest = useProjectDirectoryStore((s) => s.useFetchEnvironments)();
  const environments = useProjectEnvironments();
  const save = () => bindDirectory(projectId, environmentId);
  return (
    <>
      <Flexbox
        gap={12}
        padding={16}
        style={{ maxHeight: 'calc(100dvh - 200px)', overflowY: 'auto' }}
      >
        <Text type="secondary">{t('directories.bindDescription')}</Text>
        <Flexbox gap={6}>
          <Text weight={500}>{t('directories.currentFolder')}</Text>
          <Flexbox horizontal align="center" gap={8}>
            {getDeviceIcon(device?.platform, 16)}
            <Text fontSize={13}>{deviceName}</Text>
          </Flexbox>
          <Flexbox horizontal align="start" gap={8}>
            <Icon icon={FolderIcon} size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <Text fontSize={13} style={{ overflowWrap: 'anywhere' }} type="secondary">
              {options.path}
            </Text>
          </Flexbox>
        </Flexbox>
        <Text>{t('directories.project')}</Text>
        {projectSync.error ? (
          <AsyncError error={projectSync.error} onRetry={projectSync.revalidate} />
        ) : (
          <Select
            aria-label={t('directories.project')}
            disabled={pending || !!options.projectId}
            placeholder={t('directories.project')}
            value={projectId}
            options={[
              ...projects.map((project) => ({
                label: (
                  <Flexbox horizontal align="center" gap={8}>
                    <ProjectAvatar avatar={project.avatar} id={project.id} name={project.name} />
                    {project.name}
                  </Flexbox>
                ),
                value: project.id,
              })),
              {
                label: (
                  <Flexbox horizontal align="center" gap={8}>
                    <Icon icon={PlusIcon} size={16} />
                    {t('directories.createProject')}
                  </Flexbox>
                ),
                value: CREATE,
              },
            ]}
            onChange={(value) =>
              value === CREATE
                ? openCreateProjectModal({ onCreated: (project) => setProjectId(project.id) })
                : setProjectId(value ?? '')
            }
          />
        )}
        <Text>{t('directories.environment')}</Text>
        {environmentsRequest.error ? (
          <AsyncError error={environmentsRequest.error} onRetry={environmentsRequest.revalidate} />
        ) : (
          <Select
            aria-label={t('directories.environment')}
            disabled={pending}
            placeholder={t('directories.environment')}
            value={environmentId}
            optionRender={(option) => {
              const env = environments.find((env) => env.id === option.value);
              const source = env?.configuration.sources?.find((source) => source.kind === 'git');
              return (
                <Flexbox horizontal align="center" gap={8}>
                  <Text>{option.label}</Text>
                  {source && (
                    <Text fontSize={12} type="secondary">
                      {source.url.replace('https://github.com/', 'GitHub · ')}
                    </Text>
                  )}
                </Flexbox>
              );
            }}
            options={[
              ...environments.map((env) => ({
                label: env.name,
                value: env.id,
              })),
              {
                label: (
                  <Flexbox horizontal align="center" gap={8}>
                    <Icon icon={PlusIcon} size={16} />
                    {t('directories.newEnvironment')}
                  </Flexbox>
                ),
                value: CREATE,
              },
            ]}
            onChange={(value) =>
              value === CREATE
                ? openEnvironmentModal({
                    name,
                    repositoryUrl: options.repositoryUrl,
                    deviceId: options.deviceId,
                    path: options.path,
                    onSaved: (env) => setEnvironmentId(env.id),
                  })
                : setEnvironmentId(value ?? '')
            }
          />
        )}
        {!!options.topicIds?.length && (
          <Text fontSize={12} type="secondary">
            {t('directories.autoFileTopics', { count: options.topicIds.length })}
          </Text>
        )}
        {error ? (
          <Alert
            showIcon
            description={error instanceof Error ? error.message : undefined}
            title={t('directories.bindFailed')}
            type="error"
          />
        ) : null}
      </Flexbox>
      <ModalFooter>
        <Button disabled={pending} onClick={close}>
          {t('cancel', { ns: 'common' })}
        </Button>
        <Button
          disabled={!projectId || !environmentId || !name.trim()}
          loading={pending}
          variant="primary"
          onClick={save}
        >
          {t('directories.bind')}
        </Button>
      </ModalFooter>
    </>
  );
}
export const openBindDirectoryModal = (options: BindDirectoryOptions) =>
  createModal({
    title: t('directories.bind', { ns: 'project' }),
    content: <BindDirectoryContent {...options} />,
    footer: null,
    styles: { content: { padding: 0 } },
    width: 480,
  });
