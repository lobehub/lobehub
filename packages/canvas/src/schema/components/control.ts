import type { CanvasComponentSpec } from '../types';
import { disabled, fieldLabel, optionValue, size } from './shared';

export const CANVAS_CONTROL_COMPONENTS: readonly CanvasComponentSpec[] = [
  {
    attributes: {
      block: { description: 'Full width.', type: 'boolean' },
      disabled,
      size,
      type: {
        description: 'Visual weight.',
        type: 'enum',
        values: ['primary', 'default', 'text', 'link'],
      },
      value: { description: 'Value sent with the change event when clicked.', type: 'string' },
    },
    category: 'control',
    children: 'content',
    description: 'Button. Clicking fires lobe-change with its value.',
    example: '<lobe-button type="primary" value="refresh">Recalculate</lobe-button>',
    tag: 'lobe-button',
  },
  {
    attributes: {
      label: fieldLabel,
      disabled,
      placeholder: { description: 'Placeholder text.', type: 'string' },
      size,
      value: optionValue,
    },
    category: 'control',
    children: 'options',
    description: 'Dropdown select with <lobe-option> children.',
    example:
      '<lobe-select id="range" value="30d"><lobe-option value="7d">7 days</lobe-option><lobe-option value="30d">30 days</lobe-option></lobe-select>',
    tag: 'lobe-select',
  },
  {
    attributes: { label: fieldLabel, disabled, size, value: optionValue },
    category: 'control',
    children: 'options',
    description: 'Segmented switch between a few views, with <lobe-option> children.',
    example:
      '<lobe-segmented id="view" value="chart"><lobe-option value="chart">Chart</lobe-option><lobe-option value="table">Table</lobe-option></lobe-segmented>',
    tag: 'lobe-segmented',
  },
  {
    attributes: { label: fieldLabel, disabled, value: optionValue },
    category: 'control',
    children: 'options',
    description: 'Radio group with <lobe-option> children.',
    example:
      '<lobe-radio-group value="a"><lobe-option value="a">A</lobe-option><lobe-option value="b">B</lobe-option></lobe-radio-group>',
    tag: 'lobe-radio-group',
  },
  {
    attributes: {
      disabled,
      value: { description: 'Option value.', required: true, type: 'string' },
    },
    category: 'control',
    children: 'content',
    description:
      'One option inside a select, segmented, radio group, chip select or combobox. Text content is the label.',
    example: '<lobe-option value="7d">7 days</lobe-option>',
    parents: [
      'lobe-select',
      'lobe-segmented',
      'lobe-radio-group',
      'lobe-chip-select',
      'lobe-combobox',
    ],
    tag: 'lobe-option',
  },
  {
    attributes: {
      checked: { description: 'On by default.', type: 'boolean' },
      disabled,
      label: { description: 'Label next to the switch.', type: 'string' },
    },
    category: 'control',
    children: 'none',
    description: 'On/off switch.',
    example: '<lobe-switch id="cached" label="Include cached" checked></lobe-switch>',
    tag: 'lobe-switch',
  },
  {
    attributes: {
      checked: { description: 'Checked by default.', type: 'boolean' },
      disabled,
    },
    category: 'control',
    children: 'content',
    description: 'Checkbox. Text content is the label.',
    example: '<lobe-checkbox id="opus" checked>Opus</lobe-checkbox>',
    tag: 'lobe-checkbox',
  },
  {
    attributes: {
      label: fieldLabel,
      disabled,
      placeholder: { description: 'Placeholder text.', type: 'string' },
      size,
      value: { description: 'Initial value.', type: 'string' },
    },
    category: 'control',
    children: 'none',
    description: 'Single-line text input.',
    example: '<lobe-input id="q" placeholder="Filter models"></lobe-input>',
    tag: 'lobe-input',
  },
  {
    attributes: {
      label: fieldLabel,
      disabled,
      max: { description: 'Maximum. Default 100.', type: 'number' },
      min: { description: 'Minimum. Default 0.', type: 'number' },
      step: { description: 'Step. Default 1.', type: 'number' },
      value: { description: 'Initial value.', type: 'number' },
    },
    category: 'control',
    children: 'none',
    description: 'Slider for a numeric parameter.',
    example: '<lobe-slider id="share" min="0" max="100" value="40"></lobe-slider>',
    tag: 'lobe-slider',
  },
  {
    attributes: {
      disabled,
      label: fieldLabel,
      placeholder: { description: 'Placeholder text.', type: 'string' },
      rows: { description: 'Visible lines. Default 3.', type: 'number' },
      value: { description: 'Initial value.', type: 'string' },
    },
    category: 'control',
    children: 'none',
    description: 'Multi-line text input. Fires lobe-change with the text as it is typed.',
    example:
      '<lobe-textarea id="notes" label="Notes" placeholder="Anything to add"></lobe-textarea>',
    tag: 'lobe-textarea',
  },
  {
    attributes: {
      disabled,
      label: fieldLabel,
      value: { description: 'JSON array of the selected option values.', type: 'json' },
    },
    category: 'control',
    children: 'options',
    description:
      'Multi-select chips with <lobe-option> children. Fires lobe-change with the array of selected values.',
    example:
      '<lobe-chip-select id="models" value=\'["opus"]\'><lobe-option value="opus">Opus</lobe-option><lobe-option value="sonnet">Sonnet</lobe-option></lobe-chip-select>',
    tag: 'lobe-chip-select',
  },
  {
    attributes: {
      disabled,
      label: fieldLabel,
      placeholder: { description: 'Placeholder text.', type: 'string' },
      value: { description: 'Initial date, YYYY-MM-DD.', type: 'string' },
    },
    category: 'control',
    children: 'none',
    description: 'Date picker. Fires lobe-change with the date as YYYY-MM-DD.',
    example: '<lobe-date-picker id="from" label="From" value="2026-10-01"></lobe-date-picker>',
    tag: 'lobe-date-picker',
  },
  {
    attributes: {
      disabled,
      label: fieldLabel,
      placeholder: { description: 'Placeholder text.', type: 'string' },
      value: optionValue,
    },
    category: 'control',
    children: 'options',
    description: 'Searchable dropdown for long option lists, with <lobe-option> children.',
    example:
      '<lobe-combobox id="team" placeholder="Find a team"><lobe-option value="core">Core</lobe-option><lobe-option value="growth">Growth</lobe-option></lobe-combobox>',
    tag: 'lobe-combobox',
  },
];
