import {
  type PptxCommandArgs,
  type PptxCommandId,
  type PptxShapePreset,
  usePptxCommands,
  usePptxCommandState,
} from '@betteroffice/pptx-react';
import { ActionIcon, ColorPicker, Divider, Flexbox, Select } from '@lobehub/ui';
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
  CaseSensitiveIcon,
  CircleIcon,
  CopyIcon,
  CornerDownRightIcon,
  DiamondIcon,
  FilePlus2Icon,
  ImageIcon,
  ItalicIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
  type LucideIcon,
  MinusIcon,
  MoveRightIcon,
  PaintBucketIcon,
  RectangleHorizontalIcon,
  RedoIcon,
  ShapesIcon,
  SplineIcon,
  SquareIcon,
  SquareRoundCornerIcon,
  StarIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  Trash2Icon,
  TriangleIcon,
  TypeIcon,
  UnderlineIcon,
  UndoIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import MenuButton from './MenuButton';
import PageBackground from './PageBackground';
import { ShapeStyleTools, TableMenu } from './ShapeTools';
import type { DeckActions } from './useDeckActions';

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

const LINES = [
  { arrow: false, geometry: 'straightConnector1', icon: MinusIcon, key: 'line' },
  { arrow: true, geometry: 'straightConnector1', icon: MoveRightIcon, key: 'arrow' },
  { arrow: true, geometry: 'bentConnector3', icon: CornerDownRightIcon, key: 'elbow' },
  { arrow: true, geometry: 'curvedConnector3', icon: SplineIcon, key: 'curve' },
] as const;

const SPACINGS = [
  { key: 'normal', value: 0 },
  { key: 'wide', value: 1 },
  { key: 'wider', value: 3 },
] as const;

const SlideMenu = ({ actions }: { actions: DeckActions }) => {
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
              {
                children: layouts.map(({ args, label }, index) => ({
                  key: `change-${args.layoutPartPath}`,
                  label: label || t('toolbar.slide.layout', { number: index + 1 }),
                  onClick: () => actions.setLayout(args.layoutPartPath!),
                })),
                disabled: !actions.enabled,
                icon: LayoutDashboardIcon,
                key: 'changeLayout',
                label: t('toolbar.slide.changeLayout'),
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

const ShapeMenu = ({ actions }: { actions: DeckActions }) => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const tool = usePptxCommandState('tool');

  return (
    <MenuButton
      active={!!tool.value?.startsWith('shape:')}
      disabled={!tool.enabled}
      icon={ShapesIcon}
      title={t('toolbar.shape')}
      items={[
        ...SHAPES.map(({ geometry, icon }) => ({
          icon,
          key: geometry,
          label: t(`toolbar.shapes.${geometry}`),
          onClick: () => void commands.execute('tool', { value: `shape:${geometry}` }),
        })),
        { type: 'divider' },
        ...LINES.map(({ arrow, geometry, icon, key }) => ({
          icon,
          key,
          label: t(`toolbar.lines.${key}`),
          onClick: () => actions.addLine(geometry, arrow),
        })),
      ]}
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

const TextStyleMenu = ({ actions }: { actions: DeckActions }) => {
  const { t } = useTranslation('slides');
  const { enabled } = usePptxCommandState('bold');

  return (
    <MenuButton
      disabled={!enabled}
      icon={CaseSensitiveIcon}
      title={t('toolbar.textStyle.title')}
      items={[
        {
          icon: SuperscriptIcon,
          key: 'super',
          label: t('toolbar.textStyle.super'),
          onClick: () => actions.formatText({ baselinePct: 30 }),
        },
        {
          icon: SubscriptIcon,
          key: 'sub',
          label: t('toolbar.textStyle.sub'),
          onClick: () => actions.formatText({ baselinePct: -25 }),
        },
        {
          key: 'baseline',
          label: t('toolbar.textStyle.baseline'),
          onClick: () => actions.formatText({ baselinePct: 0 }),
        },
        { type: 'divider' },
        ...SPACINGS.map(({ key, value }) => ({
          key,
          label: t(`toolbar.textStyle.spacing.${key}`),
          onClick: () => actions.formatText({ spacingPt: value }),
        })),
      ]}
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

const InsertTools = ({ actions }: { actions: DeckActions }) => {
  const { t } = useTranslation('slides');

  return (
    <>
      <CommandButton args={null} command={'undo'} icon={UndoIcon} title={t('toolbar.undo')} />
      <CommandButton args={null} command={'redo'} icon={RedoIcon} title={t('toolbar.redo')} />
      <ToolDivider />
      <SlideMenu actions={actions} />
      <PageBackground actions={actions} />
      <CommandButton
        args={{ value: 'textBox' }}
        command={'tool'}
        icon={TypeIcon}
        title={t('toolbar.textBox')}
      />
      <ShapeMenu actions={actions} />
      <CommandButton
        args={null}
        command={'insertImage'}
        icon={ImageIcon}
        title={t('toolbar.image')}
      />
    </>
  );
};

const FormatTools = ({ actions }: { actions: DeckActions }) => {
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
      <CommandButton
        args={null}
        command={'strikethrough'}
        icon={StrikethroughIcon}
        title={t('toolbar.strikethrough')}
      />
      <ColorButton command={'textColor'} icon={BaselineIcon} title={t('toolbar.textColor')} />
      <TextStyleMenu actions={actions} />
      <AlignMenu />
      <TableMenu />
      {canStyleShape && (
        <>
          <ToolDivider />
          <ColorButton command={'shapeFill'} icon={PaintBucketIcon} title={t('toolbar.fill')} />
          <ColorButton
            command={'shapeStrokeColor'}
            icon={RectangleHorizontalIcon}
            title={t('toolbar.stroke')}
          />
          <ShapeStyleTools actions={actions} />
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
  deck: DeckActions;
  readOnly: boolean;
}

const Toolbar = ({ actions, compact, deck, readOnly }: ToolbarProps) => {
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
          {!readOnly && <InsertTools actions={deck} />}
          {!readOnly && !compact && (
            <>
              <ToolDivider />
              <FormatTools actions={deck} />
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
          <FormatTools actions={deck} />
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default Toolbar;
