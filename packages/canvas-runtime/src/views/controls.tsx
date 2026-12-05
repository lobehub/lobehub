import {
  Button,
  Checkbox,
  ChipSelect,
  Combobox,
  DatePicker,
  datePickerLocaleZhCN,
  Input,
  RadioGroup,
  Segmented,
  Select,
  Slider,
  Switch,
  TextArea,
} from '@lobehub/ui';

import type { CanvasView } from '../element';
import { pageLocale } from '../locale';
import { chipValues, isoDate } from './controlValues';
import { optionsOf, Slot } from './shared';

// Canvas markup keeps its `type` attribute; it maps onto the Button variant.
const canvasButtonVariant = (type: unknown) => {
  switch (type) {
    case 'primary': {
      return 'primary';
    }
    case 'text': {
      return 'ghost';
    }
    case 'link': {
      return 'link';
    }
    default: {
      return 'secondary';
    }
  }
};

export const controlViews: Record<string, CanvasView> = {
  'lobe-button': (context) => (
    <Button
      block={context.props.block}
      disabled={context.props.disabled}
      shape={'round'}
      size={context.props.size}
      variant={canvasButtonVariant(context.props.type)}
      onClick={() => context.change(context.props.value ?? true)}
    >
      <Slot slot={context.slot} />
    </Button>
  ),
  'lobe-checkbox': (context) => (
    <Checkbox
      checked={context.checked}
      disabled={context.props.disabled}
      variant={'a2ui'}
      onChange={(checked) => context.change(checked)}
    >
      <Slot slot={context.slot} />
    </Checkbox>
  ),
  'lobe-input': (context) => (
    <Input
      defaultValue={context.value as string | undefined}
      disabled={context.props.disabled}
      label={context.props.label}
      placeholder={context.props.placeholder}
      size={context.props.size}
      variant={'a2ui'}
      onChange={(event) => context.change(event.target.value)}
    />
  ),
  'lobe-radio-group': (context) => (
    <RadioGroup
      disabled={context.props.disabled}
      label={context.props.label}
      options={optionsOf(context.items)}
      value={context.value as string | undefined}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-segmented': (context) => (
    <Segmented
      disabled={context.props.disabled}
      label={context.props.label}
      options={optionsOf(context.items)}
      size={context.props.size}
      value={context.value as string | undefined}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-select': (context) => (
    <Select
      disabled={context.props.disabled}
      label={context.props.label}
      options={optionsOf(context.items)}
      placeholder={context.props.placeholder}
      size={context.props.size}
      style={{ minWidth: 160 }}
      value={context.value as string | undefined}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-slider': (context) => (
    <Slider
      disabled={context.props.disabled}
      label={context.props.label}
      max={context.props.max ?? 100}
      min={context.props.min ?? 0}
      step={context.props.step ?? 1}
      value={typeof context.value === 'number' ? context.value : Number(context.value ?? 0)}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-switch': (context) => (
    <Switch
      checked={context.checked}
      disabled={context.props.disabled}
      label={context.props.label}
      variant={'a2ui'}
      onChange={(checked) => context.change(checked)}
    />
  ),
  'lobe-chip-select': (context) => (
    <ChipSelect
      disabled={context.props.disabled}
      label={context.props.label}
      options={optionsOf(context.items)}
      value={chipValues(context.value)}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-combobox': (context) => (
    <Combobox
      disabled={context.props.disabled}
      label={context.props.label}
      options={optionsOf(context.items)}
      placeholder={context.props.placeholder}
      value={context.value as string | undefined}
      variant={'a2ui'}
      onChange={(value) => context.change(value)}
    />
  ),
  'lobe-date-picker': (context) => (
    <DatePicker
      disabled={context.props.disabled}
      label={context.props.label}
      locale={pageLocale() === 'zh-CN' ? datePickerLocaleZhCN : undefined}
      placeholder={context.props.placeholder}
      value={(context.value as string | undefined) || null}
      variant={'a2ui'}
      onChange={(date) => context.change(isoDate(date))}
    />
  ),
  'lobe-textarea': (context) => (
    <TextArea
      defaultValue={context.value as string | undefined}
      disabled={context.props.disabled}
      label={context.props.label}
      placeholder={context.props.placeholder}
      rows={context.props.rows ?? 3}
      variant={'a2ui'}
      onChange={(event) => context.change(event.target.value)}
    />
  ),
};
