import { taskTitleSlug } from '@lobechat/utils/taskSlug';

import type { TrpcClient } from '../../api/client';
import { resolveWorkspaceId } from '../../api/workspace';
import { resolveWebUrl } from '../../settings/webUrl';

interface AppUrlOptions {
  pathname: string;
  serverUrl: string;
  workspaceSlug?: string;
}

export const buildAppUrl = ({ pathname, serverUrl, workspaceSlug }: AppUrlOptions) => {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const path = workspaceSlug
    ? `/${encodeURIComponent(workspaceSlug)}${normalizedPath}`
    : normalizedPath;

  return new URL(path, `${serverUrl}/`).toString();
};

/**
 * `name` only adds the readable slug tail (`/task/T-501/ship-the-thing`); the
 * identifier alone still resolves the task, so omitting it stays valid.
 */
export const taskPath = (taskId: string, name?: string | null) => {
  const slug = taskTitleSlug(name);

  return `/task/${encodeURIComponent(taskId)}${slug ? `/${slug}` : ''}`;
};

export const buildTaskUrl = ({
  id,
  identifier,
  name,
  serverUrl,
  workspaceSlug,
}: Omit<AppUrlOptions, 'pathname'> & { id: string; identifier?: string; name?: string | null }) =>
  buildAppUrl({ pathname: taskPath(identifier ?? id, name), serverUrl, workspaceSlug });

export const resolveAppUrlBuilder = async (client: TrpcClient) => {
  const workspace = resolveWorkspaceId() ? await client.workspace.getById.query() : null;

  return (pathname: string) =>
    buildAppUrl({ pathname, serverUrl: resolveWebUrl(), workspaceSlug: workspace?.slug });
};

export const resolveAppUrl = async (client: TrpcClient, pathname: string) =>
  (await resolveAppUrlBuilder(client))(pathname);
