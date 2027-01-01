import { type ConnectionConfig } from '@lobehub/market-types';
// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the pre Highlighter injects from Shiki HTML; its classNames slots do not reach it
import { Block, createStaticStyles, cx, Highlighter } from '@lobehub/ui';
import { memo } from 'react';

import { genServerConfig } from '@/features/MCP/utils';
import { densityVars } from '@/styles/densityVars';

const fallback = createStaticStyles(({ css }) => {
  return {
    lite: css`
      pre {
        padding: ${densityVars.contentGap} !important;
      }
    `,
  };
});

interface PlatformProps {
  connection?: ConnectionConfig;
  identifier?: string;
  lite?: boolean;
  mobile?: boolean;
}

const Platform = memo<PlatformProps>(({ lite, identifier, connection }) => {
  const serverConfig = genServerConfig(identifier, connection);

  return (
    <Block gap={lite ? 0 : 16} padding={4} variant={lite ? 'outlined' : 'borderless'}>
      <Highlighter
        fullFeatured
        className={cx(lite && fallback.lite)}
        fileName={'MCP server config'}
        language={'json'}
        variant={'filled'}
        style={{
          fontSize: 12,
        }}
      >
        {serverConfig}
      </Highlighter>
    </Block>
  );
});

export default Platform;
