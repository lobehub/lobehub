import type { CanvasComponentSpec } from '../types';
import { CANVAS_CHART_COMPONENTS } from './chart';
import { CANVAS_CONTROL_COMPONENTS } from './control';
import { CANVAS_DATA_COMPONENTS } from './data';
import { CANVAS_LAYOUT_COMPONENTS } from './layout';
import { CANVAS_TEXT_COMPONENTS } from './text';

export {
  CANVAS_CODE_LANGUAGES,
  CANVAS_ICON_NAMES,
  CANVAS_PALETTE,
  CANVAS_TAG_PREFIX,
  CANVAS_VALUE_FORMATS,
} from './shared';

export const CANVAS_COMPONENTS: readonly CanvasComponentSpec[] = [
  ...CANVAS_LAYOUT_COMPONENTS,
  ...CANVAS_TEXT_COMPONENTS,
  ...CANVAS_DATA_COMPONENTS,
  ...CANVAS_CONTROL_COMPONENTS,
  ...CANVAS_CHART_COMPONENTS,
];

export const CANVAS_COMPONENT_MAP: ReadonlyMap<string, CanvasComponentSpec> = new Map(
  CANVAS_COMPONENTS.map((spec) => [spec.tag, spec]),
);

export const CANVAS_GLOBAL_ATTRIBUTES = new Set([
  'class',
  'hidden',
  'id',
  'role',
  'slot',
  'style',
  'title',
]);

export const isCanvasGlobalAttribute = (name: string): boolean =>
  CANVAS_GLOBAL_ATTRIBUTES.has(name) || name.startsWith('data-') || name.startsWith('aria-');
