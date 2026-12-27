import type { CanvasComponentSpec } from '../types';
import { gap, icon } from './shared';

export const CANVAS_LAYOUT_COMPONENTS: readonly CanvasComponentSpec[] = [
  {
    attributes: {
      align: {
        description: 'Cross-axis alignment.',
        type: 'enum',
        values: ['start', 'center', 'end', 'stretch', 'baseline'],
      },
      gap,
      horizontal: { description: 'Lay children out in a row.', type: 'boolean' },
      justify: {
        description: 'Main-axis distribution.',
        type: 'enum',
        values: ['start', 'center', 'end', 'space-between', 'space-around'],
      },
      wrap: { description: 'Wrap children onto new lines.', type: 'boolean' },
    },
    category: 'layout',
    children: 'content',
    description: 'Flex container. Vertical by default.',
    example: '<lobe-flex horizontal gap="12" align="center">…</lobe-flex>',
    tag: 'lobe-flex',
  },
  {
    attributes: {
      'gap': gap,
      'max-item-width': {
        description: 'Maximum item width in px before wrapping to more columns.',
        type: 'number',
      },
      'columns': {
        description: 'Number of columns. Steps down on narrow pages: 4 → 2, 3 → 2, all → 1.',
        type: 'enum',
        values: ['1', '2', '3', '4'],
      },
      'rows': { description: 'Deprecated alias of columns.', type: 'number' },
    },
    category: 'layout',
    children: 'content',
    description: 'Responsive grid. Use for stat rows and card grids.',
    example: '<lobe-grid columns="3" gap="12">…</lobe-grid>',
    tag: 'lobe-grid',
  },
  {
    attributes: {
      padding: { description: 'Inner padding in px. Default 16.', type: 'number' },
      title: { description: 'Card title.', type: 'string' },
      variant: {
        description: 'Surface style.',
        type: 'enum',
        values: ['outlined', 'filled', 'borderless'],
      },
    },
    category: 'layout',
    children: 'content',
    description: 'Card surface that groups related content.',
    example: '<lobe-card title="By model">…</lobe-card>',
    tag: 'lobe-card',
  },
  {
    attributes: {
      dashed: { description: 'Dashed line.', type: 'boolean' },
    },
    category: 'layout',
    children: 'none',
    description: 'Horizontal divider between sections.',
    example: '<lobe-divider></lobe-divider>',
    tag: 'lobe-divider',
  },
  {
    attributes: {
      value: { description: 'Key of the active tab.', type: 'string' },
    },
    category: 'layout',
    children: 'options',
    description: 'Tabs. Each <lobe-tab> child is one panel.',
    example:
      '<lobe-tabs value="model"><lobe-tab value="model" label="By model">…</lobe-tab><lobe-tab value="team" label="By team">…</lobe-tab></lobe-tabs>',
    tag: 'lobe-tabs',
  },
  {
    attributes: {
      label: { description: 'Tab label.', required: true, type: 'string' },
      value: { description: 'Tab key.', required: true, type: 'string' },
    },
    category: 'layout',
    children: 'content',
    description: 'One tab panel inside <lobe-tabs>.',
    example: '<lobe-tab value="model" label="By model">…</lobe-tab>',
    parents: ['lobe-tabs'],
    tag: 'lobe-tab',
  },
  {
    attributes: {},
    category: 'layout',
    children: 'options',
    description: 'Collapsible sections. Each <lobe-accordion-item> child is one section.',
    example:
      '<lobe-accordion><lobe-accordion-item title="Method">…</lobe-accordion-item></lobe-accordion>',
    tag: 'lobe-accordion',
  },
  {
    attributes: {
      open: { description: 'Expanded by default.', type: 'boolean' },
      title: { description: 'Section title.', required: true, type: 'string' },
    },
    category: 'layout',
    children: 'content',
    description: 'One collapsible section inside <lobe-accordion>.',
    example: '<lobe-accordion-item title="Method" open>…</lobe-accordion-item>',
    parents: ['lobe-accordion'],
    tag: 'lobe-accordion-item',
  },
  {
    attributes: {
      description: { description: 'Muted line under the title.', type: 'string' },
      eyebrow: {
        description: 'Small label above the title, e.g. a period or a category.',
        type: 'string',
      },
      icon,
      title: { description: 'Section title.', required: true, type: 'string' },
    },
    category: 'layout',
    children: 'content',
    description:
      'A titled section of the page with its content. Use it for the main parts of a long page, not around every block.',
    example:
      '<lobe-section eyebrow="October" title="Cost by team" description="All teams, USD">…</lobe-section>',
    tag: 'lobe-section',
  },
];
