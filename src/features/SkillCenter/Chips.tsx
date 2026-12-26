import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  chip: {
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    borderColor: 'currentcolor',
    borderRadius: 999,
    borderStyle: 'none',
    borderWidth: 0,
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    flex: 'none',
    font: 'inherit',
    fontSize: 13,
    lineHeight: '20px',
    paddingBlock: 4,
    paddingInline: 12,
    whiteSpace: 'nowrap',
  },
  on: {
    backgroundColor: { 'default': cssVar.colorText, ':hover': cssVar.colorText },
    color: cssVar.colorBgContainer,
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
  },
});

interface ChipsProps<T extends string> {
  items: { count: number; key: T; label: string }[];
  onChange: (key: T) => void;
  value: T;
}

/** Narrows a list to one of its parts, each with how many it holds. */
const Chips = <T extends string>({ items, onChange, value }: ChipsProps<T>) => (
  <div {...stylex.props(styles.row)}>
    {items.map(({ count, key, label }) => (
      <button
        aria-pressed={key === value}
        key={key}
        type={'button'}
        {...stylex.props(styles.chip, key === value && styles.on)}
        onClick={() => onChange(key)}
      >
        {label} {count}
      </button>
    ))}
  </div>
);

export default Chips;
