import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, type DropdownItem, DropdownMenu } from '@lobehub/ui';
import { KeyboardIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { type KeyRoute, modifierChoices, type ModifierMode } from './client/keyMapping';

interface KeyboardActionProps {
  mode: ModifierMode;
  onChange: (mode: ModifierMode) => void;
  route: KeyRoute;
}

/** Between a Mac and a PC: what the shortcut key sends there. Nothing to choose otherwise. */
const KeyboardAction = memo<KeyboardActionProps>(({ mode, onChange, route }) => {
  const { t } = useTranslation('device');
  const menu = modifierChoices(route);
  if (!menu) return null;

  const items: DropdownItem[] = [
    {
      children: menu.choices.map((choice) => ({
        checked: choice.mode === mode,
        closeOnClick: true,
        key: choice.mode,
        label: t(choice.label),
        onCheckedChange: () => onChange(choice.mode),
        type: 'checkbox' as const,
      })),
      key: 'modifier',
      label: t(menu.heading),
      type: 'group' as const,
    },
  ];

  return (
    <DropdownMenu items={items} placement={'bottomRight'}>
      <ActionIcon
        icon={KeyboardIcon}
        size={{ blockSize: 28, size: ICON_SIZE.md }}
        title={t('streaming.keyboard.title')}
        tooltipProps={{ placement: 'bottom' }}
      />
    </DropdownMenu>
  );
});

KeyboardAction.displayName = 'StreamKeyboardAction';

export default KeyboardAction;
