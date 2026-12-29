import { isRecord } from '@lobechat/utils/object';
import { surfaceText, surfaceTitle } from '@lobehub/a2ui/fallback';
import type { A2uiOperation } from '@lobehub/a2ui/types';

type Component = Record<string, unknown> & { id: string };

/** Props that place another component, by id, inside this one, as the A2UI validator reads them. */
const CHILD_PROPS = ['child', 'children', 'content', 'contentChild'];

const ROOT_ID = 'root';

const isComponent = (value: unknown): value is Component =>
  isRecord(value) && typeof value.id === 'string';

/** Components as drawn: a later one with the same id replaces the earlier. */
const componentsOf = (operations: A2uiOperation[]): Map<string, Component> => {
  const components = new Map<string, Component>();
  for (const operation of operations) {
    const update = isRecord(operation) ? operation.updateComponents : undefined;
    if (!isRecord(update) || !Array.isArray(update.components)) continue;
    for (const component of update.components)
      if (isComponent(component)) components.set(component.id, component);
  }
  return components;
};

const childrenOf = (component: Component, components: Map<string, Component>): Set<string> =>
  new Set(
    CHILD_PROPS.flatMap((prop) => component[prop]).filter(
      (ref): ref is string => typeof ref === 'string' && components.has(ref),
    ),
  );

/** How far each component sits below the root; one the root does not reach is left out. */
const depthsOf = (components: Map<string, Component>): Map<string, number> => {
  const depths = new Map<string, number>();
  if (!components.has(ROOT_ID)) return depths;
  depths.set(ROOT_ID, 0);
  // A Map visits entries added while it is walked, so this goes through the tree level by level.
  for (const [id, depth] of depths)
    for (const child of childrenOf(components.get(id)!, components))
      if (!depths.has(child)) depths.set(child, depth + 1);
  return depths;
};

/**
 * A card whose components each sit under one parent. Agents list a Section's children again in the
 * root Column, which the validator refuses because the same part would be drawn twice; the most
 * deeply nested place is the one meant, so the others are dropped.
 *
 * Undefined when nothing is listed twice, or when it can't be settled without losing a part.
 */
export const dropRepeatedChildren = (operations: A2uiOperation[]): A2uiOperation[] | undefined => {
  const components = componentsOf(operations);
  const depths = depthsOf(components);

  const parents = new Map<string, string[]>();
  for (const component of components.values())
    for (const child of childrenOf(component, components))
      parents.set(child, [...(parents.get(child) ?? []), component.id]);

  const depth = (id: string) => depths.get(id) ?? -1;
  const keptUnder = new Map<string, string>();
  for (const [child, under] of parents)
    if (under.length > 1)
      keptUnder.set(
        child,
        under.reduce((kept, parent) => (depth(parent) > depth(kept) ? parent : kept)),
      );
  if (keptUnder.size === 0) return;

  const repaired = operations.map((operation) => {
    const update = isRecord(operation) ? operation.updateComponents : undefined;
    if (!isRecord(update) || !Array.isArray(update.components)) return operation;
    return {
      ...operation,
      updateComponents: {
        ...update,
        components: update.components.map((component: unknown) =>
          isComponent(component) && Array.isArray(component.children)
            ? {
                ...component,
                children: component.children.filter(
                  (child) => !keptUnder.has(child) || keptUnder.get(child) === component.id,
                ),
              }
            : component,
        ),
      },
    } as A2uiOperation;
  });

  // Components that contain each other can lose their only way up to the root.
  return depthsOf(componentsOf(repaired)).size === depths.size ? repaired : undefined;
};

/** How much of a card's text stands in for a card that can't be drawn. */
const TEXT_MAX = 4000;

export interface SurfaceWords {
  text?: string;
  title?: string;
}

/** The heading and the words of a card that can't be drawn, as far as they can be read. */
export const surfaceWords = (operations: A2uiOperation[] | undefined): SurfaceWords => {
  const readable = operations?.filter((operation) => isRecord(operation)) ?? [];
  if (readable.length === 0) return {};
  try {
    const title = surfaceTitle(readable) || undefined;
    const text = surfaceText(readable, TEXT_MAX);
    // The words usually open with the heading, which is shown on its own.
    const body = title && text.startsWith(title) ? text.slice(title.length) : text;
    return { text: body.replace(/^ · /, '') || undefined, title };
  } catch {
    return {};
  }
};
