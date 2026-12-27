'use client';

import { Popover } from '@lobehub/ui';
import { type ReactElement, useState } from 'react';

import { useCloseOnNavigate } from '@/hooks/useCloseOnNavigate';

import {
  PrivateDeviceBlockNotice,
  type PrivateDeviceBlockNoticeProps,
} from './PrivateDeviceBlockNotice';

type PrivateDeviceBlockPopoverProps = Omit<
  PrivateDeviceBlockNoticeProps,
  'onBeforePublish' | 'onLeave' | 'variant'
> & {
  children: ReactElement;
};

export const PrivateDeviceBlockPopover = ({
  children,
  ...notice
}: PrivateDeviceBlockPopoverProps) => {
  const [open, setOpen] = useState(false);
  const popoverKey = useCloseOnNavigate(open, () => setOpen(false));
  const close = () => setOpen(false);

  return (
    <Popover
      arrow={false}
      key={popoverKey}
      open={open}
      placement={'bottomLeft'}
      trigger={'click'}
      content={
        <PrivateDeviceBlockNotice
          {...notice}
          variant={'popover'}
          onBeforePublish={close}
          onLeave={close}
        />
      }
      onOpenChange={setOpen}
    >
      {children}
    </Popover>
  );
};
