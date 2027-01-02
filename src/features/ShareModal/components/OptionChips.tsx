import { type DropdownItem, DropdownMenu, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, ChevronDownIcon, PlusIcon } from 'lucide-react';

import { ICON_SIZE } from '@/const/iconSize';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  chip: {
    cursor: 'pointer',

    display: 'inline-flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',

    height: '30px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: { 'default': cssVar.colorBorder, ':hover': cssVar.colorTextQuaternary },
    borderRadius: '15px',

    fontSize: '13px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },

    backgroundColor: 'transparent',
    backgroundImage: 'none',

    transition: `background 150ms ${cssVar.motionEaseOut}, color 150ms ${cssVar.motionEaseOut}, border-color 150ms ${cssVar.motionEaseOut}`,

    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  chipActive: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorText, ':hover': cssVar.colorText },
    color: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorBgContainer },
    opacity: { 'default': null, ':hover': 0.88 },
    backgroundColor: cssVar.colorText,
    backgroundImage: 'none',
  },
  select: {
    cursor: 'pointer',

    display: 'inline-flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',

    height: '30px',
    paddingInline: '10px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadius,

    fontSize: '13px',
    color: cssVar.colorText,

    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: 'none',

    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  selectLabel: {
    color: cssVar.colorTextDescription,
  },
});

interface ToggleChipProps {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}

export const ToggleChip = ({ checked, label, onChange }: ToggleChipProps) => (
  <button
    aria-pressed={checked}
    type={'button'}
    {...stylex.props(styles.chip, checked && styles.chipActive)}
    onClick={() => onChange(!checked)}
  >
    <Icon icon={checked ? CheckIcon : PlusIcon} />
    {label}
  </button>
);

interface SelectChipOption<T extends string> {
  label: string;
  value: T;
}

interface SelectChipProps<T extends string> {
  label: string;
  onChange: (value: T) => void;
  options: SelectChipOption<T>[];
  value: T;
}

export const SelectChip = <T extends string>({
  label,
  onChange,
  options,
  value,
}: SelectChipProps<T>) => {
  const items: DropdownItem[] = options.map((option) => ({
    extra: option.value === value ? <Icon icon={CheckIcon} size={ICON_SIZE.sm} /> : undefined,
    key: option.value,
    label: option.label,
    onClick: () => onChange(option.value),
  }));

  const current = options.find((option) => option.value === value);

  return (
    <DropdownMenu items={items} placement={'bottomLeft'}>
      <button type={'button'} {...stylex.props(styles.select)}>
        <span {...stylex.props(styles.selectLabel)}>{label}</span>
        {current?.label}
        <Icon icon={ChevronDownIcon} style={{ opacity: 0.5 }} />
      </button>
    </DropdownMenu>
  );
};
