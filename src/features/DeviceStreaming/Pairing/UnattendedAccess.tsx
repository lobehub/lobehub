'use client';

import { Button, Flexbox, Icon, Switch, Tag, Text, toast } from '@lobehub/ui';
import { LaptopIcon, MonitorIcon, SmartphoneIcon, TriangleAlertIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { electronStreamingService } from '@/services/electron/streaming';
import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { isMacOS } from '@/utils/platform';

import { deviceName, pairableDevices, unlistedGrants } from './devices';
import { showPairDialog } from './PairDialog';
import { usePairingStatus } from './usePairingStatus';

const SIMULATOR_KEY = ['streaming/simulatorTrust'];
const GRANTS_KEY = 'streaming/unattendedViewers';

/** Simulators: the account's devices open them without asking, unless their key changed. */
const SimulatorTrustRow = ({ rowClassName }: { rowClassName?: string }) => {
  const { t } = useTranslation('device');
  const { data, mutate } = useClientDataSWR(SIMULATOR_KEY, () =>
    electronStreamingService.getSimulatorTrust(),
  );
  return (
    <Flexbox horizontal align={'center'} className={rowClassName} gap={12}>
      <Icon icon={SmartphoneIcon} />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text weight={500}>{t('streaming.access.simulators.title')}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('streaming.access.simulators.desc')}
        </Text>
      </Flexbox>
      <Switch
        aria-label={t('streaming.access.simulators.title')}
        checked={data ?? true}
        onChange={async (checked) => {
          await electronStreamingService.setSimulatorTrust(checked);
          await mutate(checked, { revalidate: false });
        }}
      />
    </Flexbox>
  );
};

/**
 * This computer's unattended access: every other LobeHub desktop of the account, paired or not.
 * A paired one may view and control this computer with nobody here; pairing compares six digits,
 * so it is done while both devices are at hand. On a Mac, also whether the account's devices open
 * its Simulators without asking.
 */
const UnattendedAccess = memo<{ rowClassName?: string }>(({ rowClassName }) => {
  const { t } = useTranslation('device');
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const { data: devices, error: listError } = useDeviceList();
  const { data: status, mutate } = usePairingStatus();
  // Refetched whenever who is paired changes.
  const { data: grants, mutate: mutateGrants } = useClientDataSWR(
    [GRANTS_KEY, (status?.viewers ?? []).join()],
    () => electronStreamingService.listUnattendedViewers(),
  );
  const [revoking, setRevoking] = useState<string>();

  const others = pairableDevices(devices, currentDeviceId);
  // Grants no row below shows: revocable by name. Every grant while the list could not load.
  const unlisted = devices ? unlistedGrants(grants, others) : listError ? (grants ?? []) : [];
  const paired = new Set(status?.viewers ?? []);
  const nonePaired = !!status && others.length > 0 && !others.some((d) => paired.has(d.deviceId));

  const revoke = async (deviceId: string, name: string) => {
    setRevoking(deviceId);
    try {
      await electronStreamingService.revokeUnattendedViewer(deviceId);
      await Promise.all([mutate(), mutateGrants()]);
      toast.success(t('streaming.access.revoked', { name }));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setRevoking(undefined);
    }
  };

  return (
    <>
      <Flexbox className={rowClassName}>
        <Text fontSize={12} type={'secondary'}>
          {t('streaming.access.desc')}
        </Text>
      </Flexbox>
      {nonePaired && (
        <Flexbox horizontal align={'flex-start'} className={rowClassName} gap={8}>
          <Icon color={'var(--lobe-color-warning, #d48806)'} icon={TriangleAlertIcon} />
          <Text fontSize={13}>
            <Text strong>{t('streaming.access.noneTitle')}</Text> {t('streaming.access.noneBody')}
          </Text>
        </Flexbox>
      )}
      {listError && !devices ? (
        <Flexbox className={rowClassName}>
          <Text type={'secondary'}>{t('streaming.access.listFailed')}</Text>
        </Flexbox>
      ) : (
        !!devices &&
        others.length === 0 &&
        unlisted.length === 0 && (
          <Flexbox className={rowClassName}>
            <Text type={'secondary'}>{t('streaming.access.noDevices')}</Text>
          </Flexbox>
        )
      )}
      {others.map((device) => {
        const name = deviceName(device);
        const isPaired = paired.has(device.deviceId);
        return (
          <Flexbox
            horizontal
            align={'center'}
            className={rowClassName}
            gap={12}
            key={device.deviceId}
          >
            <Icon icon={device.platform === 'darwin' ? LaptopIcon : MonitorIcon} />
            <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
              <Text ellipsis weight={500}>
                {name}
              </Text>
              <Flexbox horizontal align={'center'} gap={6}>
                <Tag color={isPaired ? 'success' : undefined} size={'small'}>
                  {isPaired ? t('streaming.access.paired') : t('streaming.access.unpaired')}
                </Tag>
                {!isPaired && !device.online && (
                  <Text fontSize={12} type={'secondary'}>
                    {t('streaming.access.offline', { name })}
                  </Text>
                )}
              </Flexbox>
            </Flexbox>
            {isPaired ? (
              <Button
                loading={revoking === device.deviceId}
                size={'small'}
                type={'text'}
                onClick={() => void revoke(device.deviceId, name)}
              >
                {t('streaming.access.revoke')}
              </Button>
            ) : (
              <Button
                disabled={!device.online}
                size={'small'}
                type={nonePaired ? 'primary' : 'default'}
                onClick={() => showPairDialog({ deviceId: device.deviceId, mode: 'host', name })}
              >
                {t('streaming.access.pair')}
              </Button>
            )}
          </Flexbox>
        );
      })}
      {unlisted.map((grant) => (
        <Flexbox horizontal align={'center'} className={rowClassName} gap={12} key={grant.deviceId}>
          <Icon icon={MonitorIcon} />
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Text ellipsis weight={500}>
              {grant.name}
            </Text>
            <Flexbox horizontal>
              <Tag color={'success'} size={'small'}>
                {t('streaming.access.paired')}
              </Tag>
            </Flexbox>
          </Flexbox>
          <Button
            loading={revoking === grant.deviceId}
            size={'small'}
            type={'text'}
            onClick={() => void revoke(grant.deviceId, grant.name)}
          >
            {t('streaming.access.revoke')}
          </Button>
        </Flexbox>
      ))}
      {isMacOS() && <SimulatorTrustRow rowClassName={rowClassName} />}
    </>
  );
});

UnattendedAccess.displayName = 'StreamingUnattendedAccess';

export default UnattendedAccess;
