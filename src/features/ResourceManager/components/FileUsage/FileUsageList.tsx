'use client';

import { Flexbox } from '@lobehub/ui';
import { Link } from 'react-router';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import type { FileUsage } from '@/database/repositories/fileUsage';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';

import FileUsageRow from './FileUsageRow';
import { fileUsagePath } from './usagePath';

/** The places a file is used in, each opening where it is used when that place has a page. */
const FileUsageList = ({ usages }: { usages: FileUsage[] }) => {
  const channelsEnabled = useChannelsEnabled();
  const workspaceSlug = useActiveWorkspaceSlug();

  return (
    <Flexbox gap={8}>
      {usages.map((usage) => {
        const key = `${usage.kind}:${usage.id}`;
        const path = fileUsagePath(usage, { channelsEnabled });

        return path ? (
          <Link
            key={key}
            style={{ color: 'inherit' }}
            to={buildWorkspaceAwarePath(path, workspaceSlug)}
          >
            <FileUsageRow linked usage={usage} />
          </Link>
        ) : (
          <FileUsageRow key={key} usage={usage} />
        );
      })}
    </Flexbox>
  );
};

export default FileUsageList;
