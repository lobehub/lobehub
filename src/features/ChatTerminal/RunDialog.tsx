import { isDesktop } from '@lobechat/const';
import { Flexbox, Highlighter, Input, Modal, Select, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { WorkingDirectoryMenu } from '@/features/ChatInput/ControlBar/WorkingDirectoryMenu';

import { buildTargetOptions } from './targetOptions';
import { useRunScript } from './useRunScript';

const RunDialog = (props: Parameters<typeof useRunScript>[0]) => {
  const { language, onClose, script } = props;
  const { t } = useTranslation(['chat', 'common']);
  const {
    changeDirectory,
    currentDeviceId,
    cwd,
    disabled,
    error,
    offline,
    pending,
    run,
    selectDevice,
    target,
    targets,
  } = useRunScript(props);
  return (
    <Modal
      open
      cancelText={t('common:cancel')}
      confirmLoading={pending}
      okButtonProps={{ disabled }}
      okText={t('terminalPanel.script.run')}
      title={t(isDesktop ? 'terminalPanel.script.local' : 'terminalPanel.script.remote')}
      onOk={run}
      onCancel={() => {
        if (!pending) onClose();
      }}
    >
      <Flexbox gap={12}>
        <Flexbox horizontal align="center" gap={8}>
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            {isDesktop ? (
              <Input readOnly value={t('terminalPanel.targetLocal')} />
            ) : (
              <Select
                disabled={pending || !targets.length}
                options={buildTargetOptions(targets)}
                placeholder={t('terminalPanel.script.choose')}
                value={target?.deviceId ?? null}
                onChange={(next) => selectDevice(typeof next === 'string' ? next : undefined)}
              />
            )}
          </Flexbox>
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            <WorkingDirectoryMenu
              deviceDefaultCwd={target?.defaultCwd ?? undefined}
              disabled={disabled}
              isLocalDevice={isDesktop}
              key={target?.deviceId}
              selectedDir={cwd}
              targetDeviceId={isDesktop ? currentDeviceId : target?.deviceId}
              variant="field"
              emptyLabel={t(
                !isDesktop && !target
                  ? 'terminalPanel.script.directory'
                  : 'terminalPanel.script.home',
              )}
              onClear={cwd ? () => changeDirectory(null) : undefined}
              onPick={({ path }) => changeDirectory(path)}
            />
          </Flexbox>
        </Flexbox>
        {offline && <Text type="warning">{t('terminalPanel.script.offline')}</Text>}
        <div dir="ltr" style={{ maxHeight: '40vh', overflow: 'auto' }}>
          <Highlighter fullFeatured wrap collapsible={false} copyable={false} language={language}>
            {script}
          </Highlighter>
        </div>
        <Text type="secondary">{t('terminalPanel.script.warning')}</Text>
        {error && !(offline && error === t('terminalPanel.script.offline')) && (
          <Text role="alert" type="danger">
            {error}
          </Text>
        )}
      </Flexbox>
    </Modal>
  );
};
export default RunDialog;
