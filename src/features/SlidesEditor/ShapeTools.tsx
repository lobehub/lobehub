import { usePptxCommands, usePptxCommandState } from '@betteroffice/pptx-react';
import { ActionIcon, type DropdownItem, Flexbox, Popover, Slider, Text } from '@lobehub/ui';
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  LayersIcon,
  SlidersHorizontalIcon,
  SquareDashedIcon,
  TableIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import MenuButton from './MenuButton';
import type { DeckActions, LineDash } from './useDeckActions';

const WIDTHS = [0.5, 1, 1.5, 2, 3, 4, 6, 8];
const DASHES = [
  { key: 'solid', value: 'solid' },
  { key: 'dash', value: 'dash' },
  { key: 'dot', value: 'sysDot' },
  { key: 'dashDot', value: 'dashDot' },
] as const satisfies { key: string; value: LineDash }[];
const LAYERS = [
  { icon: ArrowUpToLineIcon, key: 'front' },
  { icon: ArrowUpIcon, key: 'forward' },
  { icon: ArrowDownIcon, key: 'backward' },
  { icon: ArrowDownToLineIcon, key: 'back' },
] as const;

const StrokeMenu = ({ actions }: { actions: DeckActions }) => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const { enabled, value } = usePptxCommandState('shapeStrokeWidth');

  return (
    <MenuButton
      disabled={!enabled}
      icon={SquareDashedIcon}
      title={t('toolbar.strokeStyle.title')}
      items={[
        {
          children: WIDTHS.map((points) => ({
            key: `width-${points}`,
            label: `${points} pt`,
            onClick: () => void commands.execute('shapeStrokeWidth', { points }),
            ...(value === points ? { extra: '✓' } : {}),
          })),
          key: 'widths',
          label: t('toolbar.strokeStyle.width'),
          type: 'submenu',
        },
        { type: 'divider' },
        ...DASHES.map(({ key, value: dash }): DropdownItem => ({
          disabled: value === null,
          key,
          label: t(`toolbar.strokeStyle.${key}`),
          onClick: () => actions.setDash(dash),
        })),
        { type: 'divider' },
        {
          disabled: value === null,
          key: 'none',
          label: t('toolbar.strokeStyle.none'),
          onClick: () => void commands.execute('shapeStrokeWidth', { points: null }),
        },
      ]}
    />
  );
};

const AdjustControl = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const { enabled, value } = usePptxCommandState('shapeAdjustment');
  if (!enabled || !value) return null;

  return (
    <Popover
      placement={'bottomLeft'}
      trigger={'click'}
      content={
        <Flexbox gap={4} padding={4} style={{ width: 200 }}>
          <Text fontSize={12} type={'secondary'}>
            {t('toolbar.adjust')}
          </Text>
          <Slider
            defaultValue={Math.round(value.value * 100)}
            key={`${value.name}-${value.value}`}
            max={100}
            min={0}
            onChangeComplete={(next) =>
              void commands.execute('shapeAdjustment', {
                name: value.name,
                value: Number(next) / 100,
              })
            }
          />
        </Flexbox>
      }
    >
      <ActionIcon icon={SlidersHorizontalIcon} size={'small'} title={t('toolbar.adjust')} />
    </Popover>
  );
};

const LayerMenu = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const { enabled } = usePptxCommandState('zOrder', { value: 'front' });
  const back = usePptxCommandState('zOrder', { value: 'back' });

  return (
    <MenuButton
      disabled={!enabled && !back.enabled}
      icon={LayersIcon}
      title={t('toolbar.layer.title')}
      items={LAYERS.map(({ icon, key }) => ({
        icon,
        key,
        label: t(`toolbar.layer.${key}`),
        onClick: () => void commands.execute('zOrder', { value: key }),
      }))}
    />
  );
};

export const TableMenu = () => {
  const { t } = useTranslation('slides');
  const commands = usePptxCommands();
  const insert = usePptxCommandState('tableInsert', { kind: 'row', position: 'after' });
  if (!insert.enabled) return null;

  const add = (kind: 'column' | 'row', position: 'after' | 'before') => () =>
    void commands.execute('tableInsert', { kind, position });
  const remove = (kind: 'column' | 'row') => () => void commands.execute('tableDelete', { kind });

  return (
    <MenuButton
      icon={TableIcon}
      title={t('toolbar.table.title')}
      items={[
        { key: 'rowBefore', label: t('toolbar.table.rowBefore'), onClick: add('row', 'before') },
        { key: 'rowAfter', label: t('toolbar.table.rowAfter'), onClick: add('row', 'after') },
        { key: 'colBefore', label: t('toolbar.table.colBefore'), onClick: add('column', 'before') },
        { key: 'colAfter', label: t('toolbar.table.colAfter'), onClick: add('column', 'after') },
        { type: 'divider' },
        {
          danger: true,
          key: 'rowDelete',
          label: t('toolbar.table.rowDelete'),
          onClick: remove('row'),
        },
        {
          danger: true,
          key: 'colDelete',
          label: t('toolbar.table.colDelete'),
          onClick: remove('column'),
        },
      ]}
    />
  );
};

export const ShapeStyleTools = ({ actions }: { actions: DeckActions }) => (
  <>
    <StrokeMenu actions={actions} />
    <AdjustControl />
    <LayerMenu />
  </>
);
