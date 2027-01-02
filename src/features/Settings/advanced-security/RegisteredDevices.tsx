'use client';

import { Button, CopyButton, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';
import { getDeviceIcon, getPlatformLabel } from '@/features/DeviceManager/getDeviceIcon';

import LevelTag from './LevelTag';
import QuantumResistantTag from './QuantumResistantTag';
import { useRegisteredDevices } from './useRegisteredDevices';

interface RegisteredDevicesProps {
  /** The key of this computer, which the page shows on its own. */
  except?: string;
  /** Whether the list leaves out this computer. */
  others?: boolean;
}

/** The devices that were added to the account, with the code to check each one by. */
const RegisteredDevices = ({ except, others = false }: RegisteredDevicesProps) => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const { data, error, isValidating, mutate } = useRegisteredDevices();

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
    fields = devices.map((device) => ({
      avatar: getDeviceIcon(device.platform),
      children: (
        <Flexbox horizontal align={'center'} gap={4}>
          <Text code fontSize={12}>
            {device.securityCode}
          </Text>
          <CopyButton content={device.securityCode} size={'small'} />
        </Flexbox>
      ),
      desc: [
        getPlatformLabel(device.platform),
        t('deviceSecurity.devices.addedAt', {
          date: dayjs(device.registeredAt).format('YYYY-MM-DD'),
        }),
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
    }));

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
