import { LUCIDE_NAMES } from '@lobehub/a2ui/icons/names';

import type { CanvasAttributeSpec, CanvasComponentSpec } from '../types';

export const CANVAS_TAG_PREFIX = 'lobe-';

export const CANVAS_PALETTE = [
  'red',
  'volcano',
  'orange',
  'gold',
  'yellow',
  'lime',
  'green',
  'cyan',
  'blue',
  'geekblue',
  'purple',
  'magenta',
  'gray',
] as const;

export const CANVAS_VALUE_FORMATS = ['number', 'compact', 'percent', 'currency'] as const;

export const CANVAS_CODE_LANGUAGES = [
  'bash',
  'c',
  'cpp',
  'csharp',
  'css',
  'diff',
  'dockerfile',
  'go',
  'html',
  'java',
  'javascript',
  'json',
  'jsx',
  'kotlin',
  'python',
  'ruby',
  'rust',
  'sql',
  'swift',
  'toml',
  'tsx',
  'typescript',
  'yaml',
] as const;

export const size: CanvasAttributeSpec = {
  description: 'Control size.',
  type: 'enum',
  values: ['small', 'middle', 'large'],
};

export const gap: CanvasAttributeSpec = {
  description: 'Gap between children in px.',
  type: 'number',
};

export const optionValue: CanvasAttributeSpec = {
  description: 'Value of the selected option; matches a child <lobe-option value>.',
  type: 'string',
};

export const disabled: CanvasAttributeSpec = {
  description: 'Disable the control.',
  type: 'boolean',
};

export const CANVAS_ICON_NAMES: readonly string[] = LUCIDE_NAMES.split(' ');

export const icon: CanvasAttributeSpec = {
  description:
    'Lucide icon name from the Icons list at the end of this reference; other names show no icon.',
  type: 'string',
};

export const fieldLabel: CanvasAttributeSpec = {
  description: 'Field label shown above the control.',
  type: 'string',
};

export const chartHeading: Record<string, CanvasAttributeSpec> = {
  subtitle: { description: 'Muted line under the chart title.', type: 'string' },
  title: { description: 'Chart title, drawn above the chart.', type: 'string' },
};

export const chartAttributes: Record<string, CanvasAttributeSpec> = {
  'categories': {
    description: 'JSON array of the data keys to plot as series.',
    required: true,
    type: 'json',
  },
  'colors': {
    description: `JSON array of palette names, one per category: ${CANVAS_PALETTE.join(', ')}.`,
    type: 'json',
  },
  'data': {
    description: 'JSON array of row objects.',
    required: true,
    type: 'json',
  },
  'height': { description: 'Chart height in px. Default 240.', type: 'number' },
  'index': { description: 'Row key used for the x axis.', required: true, type: 'string' },
  'show-legend': {
    description: 'Show the legend. Default: shown when there are two or more series.',
    type: 'boolean',
  },
  'unit': { description: 'Unit appended to formatted values, e.g. "ms".', type: 'string' },
  'value-format': {
    description: 'How values are formatted.',
    type: 'enum',
    values: CANVAS_VALUE_FORMATS,
  },
};

export const chart = (
  tag: string,
  description: string,
  extra: Record<string, CanvasAttributeSpec> = {},
): CanvasComponentSpec => ({
  attributes: { ...chartAttributes, ...chartHeading, ...extra },
  category: 'chart',
  children: 'none',
  description,
  example: `<${tag} index="month" categories='["cost"]' data='[{"month":"Sep","cost":1200},{"month":"Oct","cost":1840}]'></${tag}>`,
  tag,
});
