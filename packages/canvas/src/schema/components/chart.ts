import type { CanvasComponentSpec } from '../types';
import { CANVAS_PALETTE, chart, chartAttributes, chartHeading } from './shared';

export const CANVAS_CHART_COMPONENTS: readonly CanvasComponentSpec[] = [
  {
    attributes: {},
    category: 'chart',
    children: 'text',
    description:
      'Diagram drawn from Mermaid text: flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, timeline, mindmap and the other Mermaid types. Use it for every flowchart, sequence or architecture diagram instead of drawing SVG by hand. The diagram is the text content: write < as &lt; and & as &amp;. Invalid Mermaid is rejected with the parser error.',
    example:
      '<lobe-mermaid>\nflowchart TD\n  A[Request] --&gt; B{Token valid?}\n  B -- yes --&gt; C[Response]\n  B -- no --&gt; D[Refresh]\n</lobe-mermaid>',
    tag: 'lobe-mermaid',
  },
  chart('lobe-area-chart', 'Area chart for trends over time.', {
    stack: { description: 'Stack series.', type: 'boolean' },
  }),
  chart('lobe-bar-chart', 'Bar chart for comparing categories.', {
    layout: { description: 'Bar direction.', type: 'enum', values: ['horizontal', 'vertical'] },
    stack: { description: 'Stack series.', type: 'boolean' },
  }),
  chart('lobe-line-chart', 'Line chart for trends.'),
  {
    attributes: {
      ...chartHeading,
      'category': {
        description: 'Row key that groups points into series.',
        required: true,
        type: 'string',
      },
      'colors': chartAttributes.colors,
      'data': chartAttributes.data,
      'height': chartAttributes.height,
      'show-legend': chartAttributes['show-legend'],
      'size': { description: 'Row key that scales each point.', type: 'string' },
      'x': { description: 'Row key for the x value.', required: true, type: 'string' },
      'y': { description: 'Row key for the y value.', required: true, type: 'string' },
    },
    category: 'chart',
    children: 'none',
    description: 'Scatter chart for correlation between two measures.',
    example:
      '<lobe-scatter-chart x="latency" y="cost" category="model" data=\'[{"model":"Opus","latency":2.1,"cost":11}]\'></lobe-scatter-chart>',
    tag: 'lobe-scatter-chart',
  },
  chart('lobe-radar-chart', 'Radar chart for comparing a few items across several dimensions.'),
  {
    attributes: {
      ...chartHeading,
      'category': { description: 'Row key holding the value.', required: true, type: 'string' },
      'colors': chartAttributes.colors,
      'data': chartAttributes.data,
      'index': { description: 'Row key holding the slice name.', required: true, type: 'string' },
      'unit': chartAttributes.unit,
      'value-format': chartAttributes['value-format'],
      'variant': { description: 'Shape.', type: 'enum', values: ['donut', 'pie'] },
    },
    category: 'chart',
    children: 'none',
    description: 'Donut or pie chart for shares of a whole.',
    example:
      '<lobe-donut-chart index="model" category="cost" data=\'[{"model":"Opus","cost":61},{"model":"GPT","cost":22}]\'></lobe-donut-chart>',
    tag: 'lobe-donut-chart',
  },
  {
    attributes: {
      ...chartHeading,
      'data': {
        description: 'JSON array of {"name","value"}.',
        required: true,
        type: 'json',
      },
      'unit': chartAttributes.unit,
      'value-format': chartAttributes['value-format'],
    },
    category: 'chart',
    children: 'none',
    description: 'Ranked horizontal bars, best for top-N lists.',
    example: '<lobe-bar-list data=\'[{"name":"Code review","value":9870}]\'></lobe-bar-list>',
    tag: 'lobe-bar-list',
  },
  {
    attributes: {
      categories: chartAttributes.categories,
      colors: chartAttributes.colors,
      data: chartAttributes.data,
      index: chartAttributes.index,
      kind: { description: 'Shape.', type: 'enum', values: ['area', 'line', 'bar'] },
    },
    category: 'chart',
    children: 'none',
    description: 'Tiny inline trend chart without axes.',
    example:
      '<lobe-spark-chart kind="area" index="d" categories=\'["v"]\' data=\'[{"d":1,"v":3},{"d":2,"v":5}]\'></lobe-spark-chart>',
    tag: 'lobe-spark-chart',
  },
  {
    attributes: {
      ...chartHeading,
      data: {
        description: `JSON array of {"color","tooltip"?}. color is a status (good, warn, bad, neutral) or a palette name: ${CANVAS_PALETTE.join(', ')}.`,
        required: true,
        type: 'json',
      },
    },
    category: 'chart',
    children: 'none',
    description: 'Row of status blocks, e.g. daily uptime.',
    example: '<lobe-tracker data=\'[{"color":"green","tooltip":"Oct 1"}]\'></lobe-tracker>',
    tag: 'lobe-tracker',
  },
  {
    attributes: {
      ...chartHeading,
      data: {
        description: 'JSON array of {"date":"YYYY-MM-DD","count"}.',
        required: true,
        type: 'json',
      },
    },
    category: 'chart',
    children: 'none',
    description: 'Calendar heatmap of daily activity.',
    example: '<lobe-heatmap data=\'[{"date":"2026-10-01","count":4}]\'></lobe-heatmap>',
    tag: 'lobe-heatmap',
  },
  {
    attributes: {
      ...chartHeading,
      data: {
        description: 'JSON array of {"name","value"} in funnel order.',
        required: true,
        type: 'json',
      },
    },
    category: 'chart',
    children: 'none',
    description: 'Funnel chart for conversion between stages.',
    example:
      '<lobe-funnel-chart data=\'[{"name":"Visit","value":1000},{"name":"Sign up","value":120}]\'></lobe-funnel-chart>',
    tag: 'lobe-funnel-chart',
  },
  {
    attributes: {
      'label': { description: 'Text under the value.', type: 'string' },
      'max': { description: 'Maximum. Default 100.', type: 'number' },
      'min': { description: 'Minimum. Default 0.', type: 'number' },
      'title': chartHeading.title,
      'unit': chartAttributes.unit,
      'value': { description: 'The value.', required: true, type: 'number' },
      'value-format': chartAttributes['value-format'],
    },
    category: 'chart',
    children: 'none',
    description: 'Half-ring gauge for one value within min..max, e.g. a score or utilization.',
    example: '<lobe-gauge value="72" label="Health score"></lobe-gauge>',
    tag: 'lobe-gauge',
  },
  {
    attributes: {
      ...chartHeading,
      'data': {
        description: 'JSON array of {"name","value","group"?}. group frames rows into blocks.',
        required: true,
        type: 'json',
      },
      'height': chartAttributes.height,
      'unit': chartAttributes.unit,
      'value-format': chartAttributes['value-format'],
    },
    category: 'chart',
    children: 'none',
    description: 'Treemap: parts of a whole as nested rectangles.',
    example:
      '<lobe-treemap value-format="currency" data=\'[{"name":"Opus","value":11236,"group":"Anthropic"},{"name":"GPT","value":3200,"group":"OpenAI"}]\'></lobe-treemap>',
    tag: 'lobe-treemap',
  },
  {
    attributes: {
      ...chartHeading,
      'height': chartAttributes.height,
      'links': {
        description: 'JSON array of {"source","target","value"} flows between named nodes.',
        required: true,
        type: 'json',
      },
      'unit': chartAttributes.unit,
      'value-format': chartAttributes['value-format'],
    },
    category: 'chart',
    children: 'none',
    description: 'Sankey diagram of flows between stages, e.g. budget or traffic paths.',
    example:
      '<lobe-sankey-chart links=\'[{"source":"Budget","target":"Opus","value":11},{"source":"Budget","target":"Sonnet","value":4}]\'></lobe-sankey-chart>',
    tag: 'lobe-sankey-chart',
  },
  {
    attributes: {
      ...chartHeading,
      data: {
        description: 'JSON array of {"date","open","high","low","close"}.',
        required: true,
        type: 'json',
      },
      height: chartAttributes.height,
      unit: chartAttributes.unit,
    },
    category: 'chart',
    children: 'none',
    description: 'Candlestick chart of open/high/low/close prices.',
    example:
      '<lobe-candlestick-chart data=\'[{"date":"2026-10-01","open":10,"high":12,"low":9,"close":11}]\'></lobe-candlestick-chart>',
    tag: 'lobe-candlestick-chart',
  },
  {
    attributes: {
      colors: chartAttributes.colors,
      data: {
        description: 'JSON array of {"name","value"}; the bar splits by value.',
        required: true,
        type: 'json',
      },
    },
    category: 'chart',
    children: 'none',
    description: 'One bar split into parts with a legend, e.g. used vs free quota.',
    example:
      '<lobe-category-bar data=\'[{"name":"Used","value":61},{"name":"Free","value":39}]\'></lobe-category-bar>',
    tag: 'lobe-category-bar',
  },
];
