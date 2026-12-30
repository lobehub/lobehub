import type { BuiltinInspector, BuiltinRender } from '@lobechat/types';

/** Renders of the tools in `businessBuiltinTools`, keyed by tool identifier then API name. */
export const businessBuiltinRenders: Record<string, Record<string, BuiltinRender>> = {};

/** Inspectors of the tools in `businessBuiltinTools`, keyed by tool identifier then API name. */
export const businessBuiltinInspectors: Record<string, Record<string, BuiltinInspector>> = {};
