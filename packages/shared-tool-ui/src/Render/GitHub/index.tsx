'use client';

import type { BuiltinRenderProps } from '@lobechat/types';
import { memo, useMemo } from 'react';

import { EntityResult } from '../Entities';
import { buildGitHubRenderModel } from './utils';

const GitHubRender = memo<BuiltinRenderProps<Record<string, unknown>, unknown, unknown>>(
  ({ apiName, args, content, pluginError }) => {
    const model = useMemo(
      () => buildGitHubRenderModel({ apiName, args, content, pluginError }),
      [apiName, args, content, pluginError],
    );

    return (
      <EntityResult
        entities={model.resultEntities}
        errorText={model.errorText}
        rawJson={model.rawResultJson}
        text={model.resultText}
      />
    );
  },
);

GitHubRender.displayName = 'GitHubRender';

export default GitHubRender;
