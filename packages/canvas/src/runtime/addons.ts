export const CANVAS_ADDON_NAMES = ['highlight', 'math', 'mermaid'] as const;

export type CanvasAddonName = (typeof CANVAS_ADDON_NAMES)[number];

export const isCanvasAddonName = (name: unknown): name is CanvasAddonName =>
  typeof name === 'string' && (CANVAS_ADDON_NAMES as readonly string[]).includes(name);
