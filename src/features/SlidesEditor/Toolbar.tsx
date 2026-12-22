import {
  type PptxCommandArgs,
  type PptxCommandId,
  type PptxShapePreset,
  usePptxCommands,
  usePptxCommandState,
} from '@betteroffice/pptx-react';
import {
  ActionIcon,
  type ActionIconProps,
  ColorPicker,
  Divider,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Select,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowRightIcon,
  BaselineIcon,
  BoldIcon,
  CircleIcon,
  CopyIcon,
  DiamondIcon,
  FilePlus2Icon,
  ImageIcon,
  ItalicIcon,
  LayoutTemplateIcon,
  type LucideIcon,
  PaintBucketIcon,
  RectangleHorizontalIcon,
  RedoIcon,
  ShapesIcon,
  SquareIcon,
  SquareRoundCornerIcon,
  StarIcon,
  Trash2Icon,
  TriangleIcon,
  TypeIcon,
  UnderlineIcon,
  UndoIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  bar: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
    flex: 'none',
  },
  divider: { height: '16px', marginInline: '4px' },
  row: { minHeight: '44px', paddingInline: '8px' },
  secondRow: { minHeight: '36px', paddingBlockEnd: '8px', paddingInline: '8px' },
  tools: {
    '::-webkit-scrollbar': { display: 'none' },
    'flexGrow': 1,
    'minWidth': 0,
    'overflowX': 'auto',
    'scrollbarWidth': 'none',
  },
});

const FONT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 60, 72, 96];

const SHAPES = [
  { geometry: 'rect', icon: SquareIcon },
  { geometry: 'roundRect', icon: SquareRoundCornerIcon },
  { geometry: 'ellipse', icon: CircleIcon },
  { geometry: 'triangle', icon: TriangleIcon },
  { geometry: 'diamond', icon: DiamondIcon },
  { geometry: 'rightArrow', icon: ArrowRightIcon },
  { geometry: 'star5', icon: StarIcon },
] as const satisfies { geometry: PptxShapePreset; icon: LucideIcon }[];

const ALIGNMENTS = [
  { icon: AlignLeftIcon, key: 'left', value: 'l' },
  { icon: AlignCenterIcon, key: 'center', value: 'ctr' },
  { icon: AlignRightIcon, key: 'right', value: 'r' },
  { icon: AlignJustifyIcon, key: 'justify', value: 'just' },
] as const;

const ToolDivider = () => (
  <Divider className={stylex.props(styles.divider).className} orientation={'vertical'} />
);

interface CommandButtonProps<K extends PptxCommandId> {
  args: PptxCommandArgs[K];
  command: K;
  icon: LucideIcon;
  title: string;
}

const CommandButton = <K extends PptxCommandId>({
  args,
  command,
  icon,
  title,
}: CommandButtonProps<K>) => {
  const commands = usePptxCommands();
  const state = usePptxCommandState(command, args);

  return (
    <ActionIcon
      active={state.active === true}
      aria-label={title}
      aria-pressed={state.active === undefined ? undefined : state.active === true}
      disabled={!state.enabled}
      icon={icon}
      size={'small'}
      title={title}
      // Keeps the text selection the command applies to.
      onClick={() => void commands.execute(command, args)}
      onMouseDown={(event) => event.preventDefault()}
    />
  );
};

const MenuButton = ({
  items,
  ...props
}: Pick<ActionIconProps, 'active' | 'disabled' | 'icon' | 'title'> & { items: DropdownItem[] }) => (
  <DropdownMenu items={items}>
    <ActionIcon size={'small'} {...props} />
  </DropdownMenu>
);

const SlideMenu = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const insert = usePptxCommandState('insertSlide');
  const duplicate = usePptxCommandState('duplicateSlide');
  const remove = usePptxCommandState('deleteSlide');
  const layouts = (insert.options ?? []).filter(({ args }) => args.layoutPartPath);

  return (
    <MenuButton
      disabled={!insert.enabled}
      icon={FilePlus2Icon}
      title={t('toolbar.slide.label')}
      items={[
        {
          icon: FilePlus2Icon,
          key: 'add',
          label: t('toolbar.slide.add'),
          onClick: () => void commands.execute('insertSlide', {}),
        },
        ...(layouts.length > 0
          ? [
              {
                children: layouts.map(({ args, label }, index) => ({
                  key: args.layoutPartPath!,
                  label: label || t('toolbar.slide.layout', { number: index + 1 }),
                  onClick: () => void commands.execute('insertSlide', args),
                })),
                icon: LayoutTemplateIcon,
                key: 'layouts',
                label: t('toolbar.slide.withLayout'),
                type: 'submenu' as const,
              },
            ]
          : []),
        { type: 'divider' },
        {
          disabled: !duplicate.enabled,
          icon: CopyIcon,
          key: 'duplicate',
          label: t('toolbar.slide.duplicate'),
          onClick: () => void commands.execute('duplicateSlide', null),
        },
        {
          danger: true,
          disabled: !remove.enabled,
          icon: Trash2Icon,
          key: 'delete',
          label: t('toolbar.slide.delete'),
          onClick: () => void commands.execute('deleteSlide', null),
        },
      ]}
    />
  );
};

const ShapeMenu = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const tool = usePptxCommandState('tool');

  return (
    <MenuButton
      active={!!tool.value?.startsWith('shape:')}
      disabled={!tool.enabled}
      icon={ShapesIcon}
      title={t('toolbar.shape')}
      items={SHAPES.map(({ geometry, icon }) => ({
        icon,
        key: geometry,
        label: t(`toolbar.shapes.${geometry}`),
        onClick: () => void commands.execute('tool', { value: `shape:${geometry}` }),
      }))}
    />
  );
};

const AlignMenu = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const { enabled, value } = usePptxCommandState('alignment');
  const current = ALIGNMENTS.find((item) => item.value === value) ?? ALIGNMENTS[0];

  return (
    <MenuButton
      disabled={!enabled}
      icon={current.icon}
      title={t(`toolbar.align.${current.key}`)}
      items={ALIGNMENTS.map((item) => ({
        icon: item.icon,
        key: item.key,
        label: t(`toolbar.align.${item.key}`),
        onClick: () => void commands.execute('alignment', { value: item.value }),
      }))}
    />
  );
};

const FontControls = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const family = usePptxCommandState('fontFamily');
  const size = usePptxCommandState('fontSize');
  const families = [
    ...new Set([
      ...(family.value ? [family.value] : []),
      ...(family.options ?? []).map(({ args }) => args.family),
    ]),
  ];
  const sizes = [...new Set([...(size.value ? [size.value] : []), ...FONT_SIZES])].sort(
    (a, b) => a - b,
  );

  return (
    <>
      <Select
        aria-label={t('toolbar.fontFamily')}
        disabled={!family.enabled}
        options={families.map((value) => ({ label: value, value }))}
        placeholder={t('toolbar.fontFamily')}
        popupMatchSelectWidth={false}
        size={'small'}
        style={{ flex: 'none', width: 128 }}
        value={family.value ?? null}
        variant={'borderless'}
        onChange={(value) =>
          typeof value === 'string' && void commands.execute('fontFamily', { family: value })
        }
      />
      <Select
        aria-label={t('toolbar.fontSize')}
        disabled={!size.enabled}
        options={sizes.map((value) => ({ label: String(value), value: String(value) }))}
        placeholder={'–'}
        size={'small'}
        style={{ flex: 'none', width: 64 }}
        value={size.value ? String(size.value) : null}
        variant={'borderless'}
        onChange={(value) =>
          typeof value === 'string' && void commands.execute('fontSize', { points: Number(value) })
        }
      />
    </>
  );
};

type ColorCommand = 'shapeFill' | 'shapeStrokeColor' | 'textColor';

const ColorButton = ({
  command,
  icon,
  title,
}: {
  command: ColorCommand;
  icon: LucideIcon;
  title: string;
}) => {
  const commands = usePptxCommands();
  const { enabled, value } = usePptxCommandState(command);

  return (
    <ColorPicker
      disabled={!enabled}
      value={value ?? undefined}
      onChangeComplete={(color) =>
        void commands.execute(command, { color: color.slice(0, 7).toLowerCase() })
      }
    >
      <ActionIcon
        disabled={!enabled}
        icon={icon}
        size={'small'}
        style={enabled && value ? { boxShadow: `inset 0 -3px 0 -1px ${value}` } : undefined}
        title={title}
      />
    </ColorPicker>
  );
};

const InsertTools = () => {
  const { t } = useTranslation('slides');

  return (
    <>
      <CommandButton args={null} command={'undo'} icon={UndoIcon} title={t('toolbar.undo')} />
      <CommandButton args={null} command={'redo'} icon={RedoIcon} title={t('toolbar.redo')} />
      <ToolDivider />
      <SlideMenu />
      <CommandButton
        args={{ value: 'textBox' }}
        command={'tool'}
        icon={TypeIcon}
        title={t('toolbar.textBox')}
      />
      <ShapeMenu />
      <CommandButton
        args={null}
        command={'insertImage'}
        icon={ImageIcon}
        title={t('toolbar.image')}
      />
    </>
  );
};

const FormatTools = () => {
  const { t } = useTranslation('slides');
  // Shape tools appear with a shape: a row of disabled buttons says nothing.
  const canStyleShape = usePptxCommandState('shapeFill').enabled;

  return (
    <>
      <FontControls />
      <CommandButton args={null} command={'bold'} icon={BoldIcon} title={t('toolbar.bold')} />
      <CommandButton args={null} command={'italic'} icon={ItalicIcon} title={t('toolbar.italic')} />
      <CommandButton
        args={null}
        command={'underline'}
        icon={UnderlineIcon}
        title={t('toolbar.underline')}
      />
      <ColorButton command={'textColor'} icon={BaselineIcon} title={t('toolbar.textColor')} />
      <AlignMenu />
      {canStyleShape && (
        <>
          <ToolDivider />
          <ColorButton command={'shapeFill'} icon={PaintBucketIcon} title={t('toolbar.fill')} />
          <ColorButton
            command={'shapeStrokeColor'}
            icon={RectangleHorizontalIcon}
            title={t('toolbar.stroke')}
          />
        </>
      )}
    </>
  );
};

interface ToolbarProps {
  /** Save status, review and more: always visible at the end of the bar. */
  actions: ReactNode;
  /** A narrow panel: text tools move to a second row instead of being cut off. */
  compact: boolean;
  readOnly: boolean;
}

const Toolbar = ({ actions, compact, readOnly }: ToolbarProps) => {
  const { t } = useTranslation('slides');

  return (
    <Flexbox
      aria-label={t('toolbar.label')}
      className={stylex.props(styles.bar).className}
      role={'toolbar'}
    >
      <Flexbox horizontal align={'center'} className={stylex.props(styles.row).className} gap={8}>
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.tools).className}
          gap={2}
        >
          {!readOnly && <InsertTools />}
          {!readOnly && !compact && (
            <>
              <ToolDivider />
              <FormatTools />
            </>
          )}
        </Flexbox>
        <Flexbox horizontal align={'center'} flex={'none'} gap={2}>
          {actions}
        </Flexbox>
      </Flexbox>
      {!readOnly && compact && (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.secondRow, styles.tools).className}
          gap={2}
        >
          <FormatTools />
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default Toolbar;
