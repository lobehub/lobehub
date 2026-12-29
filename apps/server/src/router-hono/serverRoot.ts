import path from 'node:path';

export const resolveServerRoot = (
  env: Record<string, string | undefined>,
  defaultRoot: string,
): string => (env.LOBE_SERVER_ROOT ? path.resolve(env.LOBE_SERVER_ROOT) : defaultRoot);
