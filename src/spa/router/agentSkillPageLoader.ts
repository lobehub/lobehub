import type { LoaderFunctionArgs } from 'react-router';

/**
 * Route-table entry for the agent skill page's pre-paint hydrate. The route
 * tables sit in the entry chunk's static graph; resolving the real loader on
 * first use keeps the skill store in the skill page's lazy chunks.
 */
export const agentSkillPageLoader = (args: LoaderFunctionArgs) =>
  import('@/routes/(main)/agent/skills/skillPageLoader').then((module) =>
    module.agentSkillPageLoader(args),
  );
