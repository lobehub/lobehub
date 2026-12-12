import type { CanvasComponentSpec } from '../types';
import { icon } from './shared';

export const CANVAS_DATA_COMPONENTS: readonly CanvasComponentSpec[] = [
  {
    attributes: {
      'caption': {
        description: 'Muted line under the value, e.g. "of $20,000 budget".',
        type: 'string',
      },
      'icon': icon,
      'precision': { description: 'Decimal places.', type: 'number' },
      'prefix': { description: 'Text before the value, e.g. "$".', type: 'string' },
      'suffix': { description: 'Text after the value, e.g. "%".', type: 'string' },
      'title': { description: 'Label above the value.', required: true, type: 'string' },
      'trend': {
        description:
          'Direction of change against an earlier value or a target, shown next to the value. Omit when there is no comparison.',
        type: 'enum',
        values: ['up', 'down', 'flat'],
      },
      'trend-text': { description: 'Change text, e.g. "+23% MoM".', type: 'string' },
      'tone': {
        description: 'Color the value when it is bad news.',
        type: 'enum',
        values: ['negative', 'warning'],
      },
      'value': { description: 'The number.', required: true, type: 'number' },
    },
    category: 'data',
    children: 'none',
    description: 'Key number with label and optional trend.',
    example:
      '<lobe-stat title="Total cost" value="18420" prefix="$" trend="up" trend-text="+23%"></lobe-stat>',
    tag: 'lobe-stat',
  },
  {
    attributes: {
      'columns': {
        description:
          'JSON array of {"title","key","align"?:"left"|"right","format"?:"number"|"compact"|"percent"|"currency"|"badge"|"date"|"link"}. badge colors status words (done, pending, failed…); date formats ISO dates; link cells are {"text","href"} or an https URL and open in a new tab.',
        required: true,
        type: 'json',
      },
      'data': {
        description:
          'JSON array of row objects. Text cells read inline Markdown: `code`, **bold**, ~~strike~~ and [text](https://…), so a cell can hold one or several links without a link column.',
        required: true,
        type: 'json',
      },
      'page-size': {
        description: 'Rows per page; pages only when there are more rows.',
        type: 'number',
      },
      'searchable': { description: 'Show a search box above the table.', type: 'boolean' },
      'striped': { description: 'Zebra rows.', type: 'boolean' },
      'title': { description: 'Table title.', type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Data table.',
    example:
      '<lobe-table columns=\'[{"title":"Model","key":"model"},{"title":"Cost","key":"cost","align":"right","format":"currency"}]\' data=\'[{"model":"Opus","cost":11236}]\'></lobe-table>',
    tag: 'lobe-table',
  },
  {
    attributes: {
      caption: { description: 'Muted line under the bar or ring.', type: 'string' },
      label: { description: 'Label above the bar or next to the ring.', type: 'string' },
      percent: { description: 'Progress 0–100.', required: true, type: 'number' },
      status: {
        description: 'Status color.',
        type: 'enum',
        values: ['normal', 'success', 'exception', 'active'],
      },
      type: { description: 'Shape.', type: 'enum', values: ['line', 'circle'] },
    },
    category: 'data',
    children: 'none',
    description: 'Progress bar or ring.',
    example: '<lobe-progress percent="61"></lobe-progress>',
    tag: 'lobe-progress',
  },
  {
    attributes: {
      items: {
        description:
          'JSON array of {"title","description"?,"time"?,"status"?:"wait"|"process"|"finish"|"error"}. time is shown at the end of the title row (vertical only). Set status only to track real progress.',
        required: true,
        type: 'json',
      },
      vertical: { description: 'Vertical timeline.', type: 'boolean' },
    },
    category: 'data',
    children: 'none',
    description: 'Ordered steps or a timeline.',
    example:
      '<lobe-steps vertical items=\'[{"title":"Collect usage"},{"title":"Compare plans"}]\'></lobe-steps>',
    tag: 'lobe-steps',
  },
  {
    attributes: {
      columns: { description: 'Items per row. Default 2.', type: 'number' },
      items: {
        description:
          'JSON array of {"label","value","hint"?}. hint is a muted line under the value.',
        required: true,
        type: 'json',
      },
      title: { description: 'Title above the list.', type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Label/value pairs, e.g. metadata or a comparison.',
    example:
      '<lobe-descriptions items=\'[{"label":"Period","value":"Oct 2026"}]\'></lobe-descriptions>',
    tag: 'lobe-descriptions',
  },
  {
    attributes: {
      items: {
        description:
          'JSON array of {"label","value","delta"?,"trend"?:"up"|"down"|"flat"}. value is display text, e.g. "$18,420". delta is a change ("+23%"); an unsigned delta without trend shows as a plain caption.',
        required: true,
        type: 'json',
      },
    },
    category: 'data',
    children: 'none',
    description:
      'One strip of several headline numbers. Use instead of a grid of <lobe-stat> for a row of KPIs.',
    example:
      '<lobe-stat-group items=\'[{"label":"Cost","value":"$18,420","delta":"+23%","trend":"up"},{"label":"Calls","value":"1.28M"}]\'></lobe-stat-group>',
    tag: 'lobe-stat-group',
  },
  {
    attributes: {
      highlight: { description: 'Index of the option to highlight, from 0.', type: 'number' },
      options: {
        description: 'JSON array of option names, at most 5.',
        required: true,
        type: 'json',
      },
      rows: {
        description:
          'JSON array of {"feature","values"}: one value per option, true/false for a check or a cross, or short text.',
        required: true,
        type: 'json',
      },
      title: { description: 'Table title.', type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Feature matrix comparing a few options side by side.',
    example:
      '<lobe-comparison-table options=\'["Pro","Team"]\' rows=\'[{"feature":"SSO","values":[false,true]},{"feature":"Seats","values":["1","Unlimited"]}]\'></lobe-comparison-table>',
    tag: 'lobe-comparison-table',
  },
  {
    attributes: {
      items: {
        description:
          'JSON array of {"title","description"?,"time"?,"status"?:"done"|"current"|"upcoming"}.',
        required: true,
        type: 'json',
      },
    },
    category: 'data',
    children: 'none',
    description: 'Vertical timeline of dated events. Use <lobe-steps> for how-to steps.',
    example:
      '<lobe-timeline items=\'[{"title":"Beta","time":"Sep 12","status":"done"},{"title":"GA","time":"Nov 3","status":"upcoming"}]\'></lobe-timeline>',
    tag: 'lobe-timeline',
  },
  {
    attributes: {
      days: {
        description:
          'JSON array of {"date":"YYYY-MM-DD","label"?,"events":[{"title","time"?,"description"?,"location"?,"speaker"?}]}.',
        required: true,
        type: 'json',
      },
      title: { description: 'Agenda title.', type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Calendar agenda: days with timed events, e.g. a conference or a week plan.',
    example:
      '<lobe-agenda days=\'[{"date":"2026-10-05","events":[{"title":"Budget review","time":"10:00"}]}]\'></lobe-agenda>',
    tag: 'lobe-agenda',
  },
  {
    attributes: {
      connector: {
        description: 'Line joining the markers.',
        type: 'enum',
        values: ['none', 'line'],
      },
      direction: {
        description: 'Default vertical.',
        type: 'enum',
        values: ['vertical', 'horizontal'],
      },
      marker: {
        description: 'Default bullet.',
        type: 'enum',
        values: ['bullet', 'number', 'none'],
      },
      start: { description: 'First number for marker="number".', type: 'number' },
    },
    category: 'data',
    children: 'options',
    description: 'List of rich items, each a <lobe-list-item>. A plain list of text is <ul>/<ol>.',
    example:
      '<lobe-list marker="number"><lobe-list-item label="Collect usage" description="Billing export"></lobe-list-item><lobe-list-item label="Compare plans"></lobe-list-item></lobe-list>',
    tag: 'lobe-list',
  },
  {
    attributes: {
      description: { description: 'Muted line under the label.', type: 'string' },
      disabled: { description: 'Grey the item out.', type: 'boolean' },
      icon,
      label: { description: 'Item label.', type: 'string' },
      marker: { description: 'Text shown as the marker.', type: 'string' },
      value: {
        description: 'A short fact shown on the right of the label, e.g. a time or a price.',
        type: 'string',
      },
    },
    category: 'data',
    children: 'content',
    description: 'One item of a <lobe-list>. Content below the label is optional.',
    example:
      '<lobe-list-item icon="database" label="Billing export" value="Oct 31"></lobe-list-item>',
    parents: ['lobe-list'],
    tag: 'lobe-list-item',
  },
  {
    attributes: {
      'badge': { description: 'Short badge over the image.', type: 'string' },
      'description': { description: 'Up to three lines.', type: 'string' },
      'href': { description: 'Opens in a new tab when the card is clicked.', type: 'string' },
      'image-src': { description: 'A project image path.', type: 'string' },
      'layout': {
        description: 'Default vertical.',
        type: 'enum',
        values: ['vertical', 'horizontal'],
      },
      'meta': { description: 'A short fact line, e.g. "$29 / month".', type: 'string' },
      'rating': { description: '0 to 5, shown as stars.', type: 'number' },
      'rating-count': { description: 'Number of ratings.', type: 'number' },
      'subtitle': { description: 'Second line, e.g. a brand or category.', type: 'string' },
      'title': { description: 'The name.', required: true, type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Card for one product, place, person or listing.',
    example:
      '<lobe-entity-card title="Team plan" subtitle="LobeHub" meta="$29 / seat / month" description="Shared agents and SSO."></lobe-entity-card>',
    tag: 'lobe-entity-card',
  },
  {
    attributes: {
      count: { description: 'Number of reviews.', type: 'number' },
      label: { description: 'Text next to the stars.', type: 'string' },
      value: { description: '0 to 5, halves allowed.', required: true, type: 'number' },
    },
    category: 'data',
    children: 'none',
    description: 'Read-only star rating.',
    example: '<lobe-rating value="4.5" count="128"></lobe-rating>',
    tag: 'lobe-rating',
  },
  {
    attributes: {
      name: { description: 'Name; also the initials when there is no image.', type: 'string' },
      shape: { description: 'Default circle.', type: 'enum', values: ['circle', 'square'] },
      size: { description: 'Default md.', type: 'enum', values: ['sm', 'md', 'lg'] },
      src: { description: 'A project image path.', type: 'string' },
      subtitle: { description: 'Second line next to the name.', type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'Person avatar with name and subtitle.',
    example: '<lobe-avatar name="Ana Ruiz" subtitle="Finance"></lobe-avatar>',
    tag: 'lobe-avatar',
  },
  {
    attributes: {
      label: { description: 'Text next to the stack.', type: 'string' },
      max: { description: 'Faces shown before +N. Default 5.', type: 'number' },
      people: {
        description: 'JSON array of {"name"}; each face shows the initials.',
        required: true,
        type: 'json',
      },
    },
    category: 'data',
    children: 'none',
    description: 'Overlapping avatar stack with +N overflow.',
    example:
      '<lobe-avatar-group people=\'[{"name":"Ana"},{"name":"Bo"}]\' label="Owners"></lobe-avatar-group>',
    tag: 'lobe-avatar-group',
  },
  {
    attributes: {
      columns: { description: 'Images per row.', type: 'number' },
    },
    category: 'data',
    children: 'options',
    description: 'Grid of project images with captions; each image is a <lobe-image>.',
    example:
      '<lobe-image-gallery columns="2"><lobe-image src="img/before.png" caption="Before"></lobe-image><lobe-image src="img/after.png" caption="After"></lobe-image></lobe-image-gallery>',
    tag: 'lobe-image-gallery',
  },
  {
    attributes: {
      caption: { description: 'Caption under the image.', type: 'string' },
      src: { description: 'A project image path.', required: true, type: 'string' },
    },
    category: 'data',
    children: 'none',
    description: 'One image of a <lobe-image-gallery>.',
    example: '<lobe-image src="img/before.png" caption="Before"></lobe-image>',
    parents: ['lobe-image-gallery'],
    tag: 'lobe-image',
  },
];
