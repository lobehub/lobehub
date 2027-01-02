'use client';

import { Button, confirmModal, CopyButton, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';
import { getDeviceIcon, getPlatformLabel } from '@/features/DeviceManager/getDeviceIcon';
import type { RegisteredDevice } from '@/services/deviceKey';

import LevelTag from './LevelTag';
import QuantumResistantTag from './QuantumResistantTag';
import { useMasterKeyShares } from './useMasterKeyShares';
import { useRegisteredDevices } from './useRegisteredDevices';

const MASTER_KEY_KEYS = {
  has: 'deviceSecurity.masterKey.device.has',
  old: 'deviceSecurity.masterKey.device.old',
  waits: 'deviceSecurity.masterKey.device.waits',
} as const;

interface RegisteredDevicesProps {
  /** The key of this computer, which the page shows on its own. */
  except?: string;
  /** Gives a device the master key. Only there while this computer can open it. */
  onShare?: (device: RegisteredDevice) => Promise<void>;
  /** Whether the list leaves out this computer. */
  others?: boolean;
  sharing?: boolean;
}

/** The devices that were added to the account, with the code to check each one by. */
const RegisteredDevices = ({
  except,
  onShare,
  others = false,
  sharing,
}: RegisteredDevicesProps) => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const { data, error, isValidating, mutate } = useRegisteredDevices();
  const { data: account } = useMasterKeyShares();

  /** Nothing when the account has no master key, or when that is not known. */
  const masterKeyOf = ({ encryptionKey, publicKey }: RegisteredDevice) => {
    if (!account?.masterKeyId) return undefined;
    if (account.shares.some((share) => share.publicKey === publicKey)) return 'has';
    return encryptionKey ? 'waits' : 'old';
  };

  const confirmShare = (device: RegisteredDevice) =>
    confirmModal({
      content: (
        <Flexbox gap={12}>
          <Text>{t('deviceSecurity.masterKey.share.confirm')}</Text>
          <Text code fontSize={14}>
            {device.securityCode}
          </Text>
        </Flexbox>
      ),
      okText: t('deviceSecurity.masterKey.share.confirmAction'),
      onOk: () => onShare?.(device),
      title: t('deviceSecurity.masterKey.share.confirmTitle', {
        name: device.name || t('deviceSecurity.devices.unnamed'),
      }),
    });

  const devices = data?.filter((device) => device.publicKey !== except);
  let fields: FormFieldProps[];
  // An error after a good answer keeps the list, which may be outdated but is not wrong.
  if (error && !devices)
    fields = [
      {
        children: (
          <Button loading={isValidating} onClick={() => mutate()}>
            {t('deviceSecurity.problem.retry')}
          </Button>
        ),
        label: t('deviceSecurity.devices.loadFailed'),
        minWidth: undefined,
      },
    ];
  else if (!devices)
    fields = [{ label: <Skeleton height={22} width={240} />, minWidth: undefined }];
  else if (devices.length === 0)
    fields = [
      {
        desc: t(
          others ? 'deviceSecurity.devices.emptyOthersDesc' : 'deviceSecurity.devices.emptyDesc',
        ),
        label: t(others ? 'deviceSecurity.devices.emptyOthers' : 'deviceSecurity.devices.empty'),
        minWidth: undefined,
      },
    ];
  else
    fields = devices.map((device) => {
      const masterKey = masterKeyOf(device);
      return {
        avatar: getDeviceIcon(device.platform),
        children: (
          <Flexbox horizontal align={'center'} gap={4}>
            <Text code fontSize={12}>
              {device.securityCode}
            </Text>
            <CopyButton content={device.securityCode} size={'small'} />
            {onShare && masterKey === 'waits' && (
              <Button loading={sharing} size={'small'} onClick={() => confirmShare(device)}>
                {t('deviceSecurity.masterKey.share.action')}
              </Button>
            )}
          </Flexbox>
        ),
        desc: [
          getPlatformLabel(device.platform),
          t('deviceSecurity.devices.addedAt', {
            date: dayjs(device.registeredAt).format('YYYY-MM-DD'),
          }),
          masterKey && t(MASTER_KEY_KEYS[masterKey]),
        ]
          .filter(Boolean)
          .join(' · '),
        label: (
          <Flexbox horizontal align={'center'} gap={8}>
            <Text ellipsis>{device.name || t('deviceSecurity.devices.unnamed')}</Text>
            <LevelTag level={device.level} />
            {device.quantumResistant && <QuantumResistantTag />}
          </Flexbox>
        ),
        minWidth: undefined,
      };
    });

  return (
    <Form
      collapsible={false}
      form={form}
      itemsType={'group'}
      variant={'filled'}
      items={[
        {
          children: fields,
          desc: devices?.length ? t('deviceSecurity.devices.desc') : undefined,
          title: t(others ? 'deviceSecurity.devices.othersTitle' : 'deviceSecurity.devices.title'),
        },
      ]}
      {...FORM_STYLE}
    />
  );
};

export default RegisteredDevices;
