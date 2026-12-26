'use client';

import { ActionIcon, cssVar, type DropdownItem, DropdownMenu, Flexbox } from '@lobehub/ui';
import { ListFilterIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface RuleColumnHeaderProps<T extends string> {
  onChange: (value: T | undefined) => void;
  options: { label: string; value: T }[];
  title: string;
  value: T | undefined;
}

/** A column title with its filter. */
const RuleColumnHeader = <T extends string>({
  onChange,
  options,
  title,
  value,
}: RuleColumnHeaderProps<T>) => {
  const { t } = useTranslation('setting');

  const items: DropdownItem[] = [
    {
      checked: value === undefined,
      closeOnClick: true,
      key: 'any',
      label: t('settingAgent.documentRules.filter.any'),
      onCheckedChange: () => onChange(undefined),
      type: 'checkbox',
    },
    ...options.map((option) => ({
      checked: value === option.value,
      closeOnClick: true,
      key: option.value,
      label: option.label,
      // Picking the current value again takes it off.
      onCheckedChange: () => onChange(value === option.value ? undefined : option.value),
      type: 'checkbox' as const,
    })),
  ];

  return (
    <Flexbox horizontal align={'center'} gap={2}>
      <span style={value && { color: cssVar.colorText, fontWeight: 500 }}>{title}</span>
      <DropdownMenu items={items} placement={'bottomLeft'}>
        <ActionIcon
          active={!!value}
          color={value ? cssVar.colorPrimary : cssVar.colorTextTertiary}
          icon={ListFilterIcon}
          size={{ blockSize: 20, size: 12 }}
          title={t('settingAgent.documentRules.filter.title', { column: title })}
        />
      </DropdownMenu>
    </Flexbox>
  );
};

export default RuleColumnHeader;
