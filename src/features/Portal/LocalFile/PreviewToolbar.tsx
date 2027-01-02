import { Flexbox, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';

import { densityTokens } from '@/styles/density.stylex';

import PathBreadcrumb from './PathBreadcrumb';

export { ToolbarActionButton, toolbarToggleClassNames } from '@/components/PreviewToolbarAction';

const styles = stylex.create({
  bar: {
    containerType: 'inline-size',
    flexShrink: 0,
    height: '40px',
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
    paddingInlineEnd: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  path: {
    display: {
      'default': null,
      '@container (max-width: 440px)': {
        'default': null,
        ':has(~ [data-toolbar-actions] > *)': 'none',
      },
    },
    overflow: 'hidden',
    minWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
  },
});

interface PreviewToolbarProps {
  actions?: ReactNode;
  /** Remote device the file lives on; local when absent. */
  deviceId?: string;
  path: string;
  /** Project root the path is shown relative to, when the file lives inside it. */
  rootPath?: string;
}

const PreviewToolbar = memo<PreviewToolbarProps>(({ actions, deviceId, path, rootPath }) => (
  <Flexbox
    horizontal
    align={'center'}
    className={stylex.props(styles.bar).className}
    gap={8}
    justify={'space-between'}
  >
    <Tooltip title={path}>
      <Flexbox horizontal align={'center'} className={stylex.props(styles.path).className} flex={1}>
        <PathBreadcrumb deviceId={deviceId} path={path} rootPath={rootPath} />
      </Flexbox>
    </Tooltip>
    {actions && (
      <Flexbox
        data-toolbar-actions
        horizontal
        align={'center'}
        flex={'none'}
        gap={2}
        style={{ marginInlineStart: 'auto' }}
      >
        {actions}
      </Flexbox>
    )}
  </Flexbox>
));

PreviewToolbar.displayName = 'PreviewToolbar';

export default PreviewToolbar;
