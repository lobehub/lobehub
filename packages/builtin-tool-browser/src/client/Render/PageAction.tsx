'use client';

import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { Globe } from 'lucide-react';
import { memo } from 'react';

import type { BrowserPageState } from '../../types';

/** The page a click, a fill or a navigation left the browser on. */
const PageAction = memo<BuiltinRenderProps<unknown, BrowserPageState, string>>(
  ({ content, pluginState }) => {
    const { title, url } = pluginState ?? {};
    const name = title || url || content;
    if (!name) return null;

    return (
      <ToolResult>
        <ToolResultList>
          <ToolResultRow
            description={title ? url : undefined}
            icon={<Icon icon={Globe} />}
            linkProps={url && /^https?:/i.test(url) ? { href: url } : undefined}
            title={name}
          />
        </ToolResultList>
      </ToolResult>
    );
  },
);

PageAction.displayName = 'BrowserPageAction';

export default PageAction;
