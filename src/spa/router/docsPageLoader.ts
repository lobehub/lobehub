import type { LoaderFunctionArgs } from 'react-router';

// The route tables sit in the entry chunk's static graph; resolving the real
// loader on first use keeps the agent store in the resource route's lazy chunks.
export const docsPageLoader = (args: LoaderFunctionArgs) =>
  import('@/routes/(main)/resource/(home)/docsPageLoader').then((module) =>
    module.docsPageLoader(args),
  );
