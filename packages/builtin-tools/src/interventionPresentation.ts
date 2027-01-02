import {
  classifyToolInterventionPresentation,
  normalizeBuiltinToolIdentifier,
  type ToolInterventionPresentation,
} from '@lobechat/types';

import { builtinTools } from './index';

/** The tool declares that its call is answered on its own card (`interventionSurface: 'form'`). */
export const isDeclaredFormIntervention = (identifier: string, apiName?: string): boolean => {
  const currentId = normalizeBuiltinToolIdentifier(identifier);
  return (
    !!apiName &&
    builtinTools
      .find((tool) => tool.identifier === currentId)
      ?.manifest.api?.find((api) => api.name === apiName)?.interventionSurface === 'form'
  );
};

/** {@link classifyToolInterventionPresentation}, plus what the builtin tools declare themselves. */
export const resolveToolInterventionPresentation = (
  identifier: string,
  apiName?: string,
): ToolInterventionPresentation =>
  isDeclaredFormIntervention(identifier, apiName)
    ? { interactionKind: 'tool_approval', surface: 'form' }
    : classifyToolInterventionPresentation(identifier, apiName);
