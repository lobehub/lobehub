'use client';

import {
  Button,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  ModalFooter,
  useModalContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronDown } from 'lucide-react';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

// Joined split-button: main action + dropdown chevron, sharing a border like
// antd's Dropdown.Button. Both <button>s are direct children because
// DropdownMenu renders its trigger inline (Menu.Root is context-only).
const styles = stylex.create({
  splitButtonEnd: {
    marginInlineStart: '-1px',
    borderStartStartRadius: 0,
    borderEndStartRadius: 0,
  },
  splitButtonStart: {
    borderStartEndRadius: 0,
    borderEndEndRadius: 0,
  },
});

interface FooterProps {
  loading: boolean;
  onCreateAndStart: () => void;
  onCreateOnly: () => void;
}

const RunCreateFooter: FC<FooterProps> = ({ loading, onCreateAndStart, onCreateOnly }) => {
  const { t } = useTranslation('eval');
  const { close } = useModalContext();

  const menuItems: DropdownItem[] = [
    {
      key: 'createAndStart',
      label: t('run.create.confirm'),
      onClick: onCreateAndStart,
    },
  ];

  return (
    <ModalFooter>
      <Button disabled={loading} onClick={close}>
        {t('common.cancel')}
      </Button>
      <Flexbox horizontal>
        <Button
          className={stylex.props(styles.splitButtonStart).className}
          loading={loading}
          variant="primary"
          onClick={onCreateOnly}
        >
          {t('run.create.createOnly')}
        </Button>
        <DropdownMenu items={menuItems}>
          <Button
            className={stylex.props(styles.splitButtonEnd).className}
            icon={<ChevronDown size={ICON_SIZE.sm} />}
            loading={loading}
            variant="primary"
          />
        </DropdownMenu>
      </Flexbox>
    </ModalFooter>
  );
};

export default RunCreateFooter;
