import { repositoryPaths } from './repository';
import type { SandboxEnvironment } from './useEnvironmentData';

export type SearchableEnvironment = Pick<
  SandboxEnvironment,
  'configuration' | 'creator' | 'description' | 'name' | 'repository'
>;

/**
 * Environments matching the toolbar search box. Matches visible row fields
 * (name, repository, description, creator) case-insensitively.
 */
export const filterEnvironments = <T extends SearchableEnvironment>(
  environments: T[],
  keyword?: string,
): T[] => {
  const needle = keyword?.trim().toLowerCase();
  if (!needle) return environments;

  return environments.filter((environment) => {
    const repositories = environment.configuration
      ? repositoryPaths(environment.configuration)
      : environment.repository
        ? [environment.repository]
        : [];

    return [
      environment.name,
      environment.description,
      environment.creator?.fullName,
      environment.creator?.username,
      ...repositories,
    ].some((text) => text?.toLowerCase().includes(needle));
  });
};
