const isBetaHeader = (name: string) => name.toLowerCase() === 'anthropic-beta';

export const readBetaHeader = (headers?: object | null) => {
  const entry = Object.entries(headers ?? {}).find(([name]) => isBetaHeader(name));
  return typeof entry?.[1] === 'string' ? entry[1] : undefined;
};

/**
 * Add a beta to one request. A per-request `anthropic-beta` replaces the client's default
 * header, so the betas configured there and in the environment are carried over.
 */
export const withAnthropicBeta = (
  beta: string,
  requestHeaders: Record<string, any> | undefined,
  defaultHeaders?: object | null,
): Record<string, any> => {
  const betas = new Set(
    [
      readBetaHeader(defaultHeaders),
      process.env.ANTHROPIC_BETA_HEADERS,
      readBetaHeader(requestHeaders),
      beta,
    ].flatMap(
      (value) =>
        value
          ?.split(',')
          .map((item) => item.trim())
          .filter(Boolean) ?? [],
    ),
  );
  const headers = Object.fromEntries(
    Object.entries(requestHeaders ?? {}).filter(([name]) => !isBetaHeader(name)),
  );

  return { ...headers, 'anthropic-beta': [...betas].join(',') };
};
