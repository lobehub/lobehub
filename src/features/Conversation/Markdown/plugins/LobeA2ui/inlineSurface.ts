import { A2UI_CATALOG_ID, A2UI_VERSION } from '@lobehub/a2ui/constants';
import type { A2uiOperation } from '@lobehub/a2ui/types';
import { Allow, parse as parsePartialJson } from 'partial-json';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

export const A2UI_FENCE_LANGUAGE = 'a2ui';

export const INLINE_VARIANTS = ['flat', 'card', 'floor'] as const;

export type InlineVariant = (typeof INLINE_VARIANTS)[number];

export const readInlineVariant = (meta: unknown): InlineVariant => {
  const word = typeof meta === 'string' ? meta.trim().split(/\s+/)[0]?.toLowerCase() : undefined;
  return INLINE_VARIANTS.find((variant) => variant === word) ?? 'flat';
};

const INLINE_PREFIX = 'inline_';

export const inlineSurfaceId = (messageId: string, index: number) =>
  `${INLINE_PREFIX}${messageId}_${index}`;

export const parseInlineSurfaceId = (
  surfaceId: string,
): { index: number; messageId: string } | undefined => {
  if (!surfaceId.startsWith(INLINE_PREFIX)) return;
  const rest = surfaceId.slice(INLINE_PREFIX.length);
  const cut = rest.lastIndexOf('_');
  if (cut <= 0) return;
  const index = rest.slice(cut + 1);
  if (!/^\d+$/.test(index)) return;
  return { index: Number(index), messageId: rest.slice(0, cut) };
};

export interface InlineFence {
  body: string;
  variant: InlineVariant;
}

export const inlineFencesOf = (content: string): InlineFence[] => {
  const fences: InlineFence[] = [];
  visit(unified().use(remarkParse).parse(content), 'code', (node: any) => {
    if (node.lang === A2UI_FENCE_LANGUAGE)
      fences.push({ body: node.value ?? '', variant: readInlineVariant(node.meta) });
  });
  return fences;
};

export const inlineFenceIndex = (content: string | undefined, source: string) => {
  if (!content || !source) return;
  const index = inlineFencesOf(content).findIndex((fence) => fence.body.trim() === source);
  return index === -1 ? undefined : index;
};

const hashSource = (source: string) => {
  let hash = 5381;
  for (let index = 0; index < source.length; index++) {
    hash = (hash * 33) ^ source.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
};

const isOperation = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  ('createSurface' in value || 'updateComponents' in value || 'updateDataModel' in value);

const VALID_ID = /^[A-Z_a-z]\w*$/;

const toValidId = (id: string) => {
  const replaced = id.replaceAll(/\W/g, '_');
  return /^\d/.test(replaced) ? `c_${replaced}` : replaced;
};

const renameIds = (value: unknown, renamed: Map<string, string>): unknown => {
  if (typeof value === 'string') return renamed.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => renameIds(item, renamed));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renameIds(item, renamed)]),
    );
  return value;
};

const withValidIds = (components: Record<string, unknown>[]) => {
  const renamed = new Map<string, string>();
  for (const component of components) {
    if (typeof component?.id === 'string' && !VALID_ID.test(component.id))
      renamed.set(component.id, toValidId(component.id));
  }
  return renamed.size === 0
    ? components
    : (renameIds(components, renamed) as Record<string, unknown>[]);
};

const readJson = (source: string, lenient: boolean): unknown => {
  try {
    return JSON.parse(source);
  } catch {
    if (!lenient) return;
    try {
      return parsePartialJson(source);
    } catch {
      return;
    }
  }
};

type Component = Record<string, unknown> & {
  children?: unknown;
  component?: unknown;
  id?: unknown;
};

const isComplete = (component: unknown): component is Component =>
  !!component &&
  typeof component === 'object' &&
  typeof (component as Component).id === 'string' &&
  typeof (component as Component).component === 'string';

const pruneMissingChildren = (components: Component[]) => {
  const defined = new Set(components.map((component) => component.id));
  return components.map((component) =>
    Array.isArray(component.children)
      ? { ...component, children: component.children.filter((child) => defined.has(child)) }
      : component,
  );
};

const dropTrailingItem = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    if (value.length === 0) return;
    const inner = dropTrailingItem(value.at(-1));
    return inner === undefined ? value.slice(0, -1) : [...value.slice(0, -1), inner];
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    for (let index = entries.length - 1; index >= 0; index--) {
      const inner = dropTrailingItem(entries[index][1]);
      if (inner !== undefined) {
        entries[index] = [entries[index][0], inner];
        return Object.fromEntries(entries);
      }
    }
  }
  return;
};

const toOperations = (
  components: Record<string, unknown>[],
  surfaceId: string,
  data?: unknown,
): A2uiOperation[] => [
  { createSurface: { catalogId: A2UI_CATALOG_ID, surfaceId }, version: A2UI_VERSION },
  {
    updateComponents: { components: withValidIds(components), surfaceId },
    version: A2UI_VERSION,
  },
  ...(data ? [{ updateDataModel: { surfaceId, value: data }, version: A2UI_VERSION }] : []),
];

const hasEmptyList = (component: Component) =>
  Object.entries(component).some(
    ([key, value]) => key !== 'children' && Array.isArray(value) && value.length === 0,
  );

export const readStreamingSurface = (source: string, surfaceId: string): A2uiOperation[][] => {
  let value: unknown;
  try {
    value = parsePartialJson(source, Allow.ARR | Allow.OBJ);
  } catch {
    return [];
  }
  const components = (Array.isArray(value) ? value : []).filter(isComplete);
  if (components.length > 0 && hasEmptyList(components.at(-1)!)) components.pop();
  if (components.length === 0) return [];
  const head = components.slice(0, -1);
  const trimmed = dropTrailingItem(components.at(-1));
  return [
    components,
    ...(isComplete(trimmed) ? [[...head, trimmed]] : []),
    ...(head.length > 0 ? [head] : []),
  ].map((candidate) => toOperations(pruneMissingChildren(candidate), surfaceId));
};

export const parseInlineSurface = (
  source: string,
  { lenient = false, surfaceId: fixedId }: { lenient?: boolean; surfaceId?: string } = {},
): A2uiOperation[] | undefined => {
  const value = readJson(source, lenient);
  if (value === undefined) return;

  if (Array.isArray(value) && value.some(isOperation)) return value as A2uiOperation[];

  const record = value as { component?: unknown; components?: unknown } | null;
  const components = Array.isArray(value)
    ? value
    : typeof record?.component === 'string'
      ? [record]
      : record?.components;
  if (!Array.isArray(components) || components.length === 0) return;

  const surfaceId = fixedId ?? `inline_${hashSource(source)}`;
  const data =
    Array.isArray(value) || typeof record?.component === 'string'
      ? undefined
      : (value as { data?: unknown }).data;

  return toOperations(components, surfaceId, data);
};
