'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { ArrowRight } from 'lucide-react';
import { memo } from 'react';

import { toArgList } from '../args';

interface MoveLocalFilesParams {
  operations: Array<{ destination: string; source: string }>;
}

const MoveLocalFiles = memo<BuiltinInterventionProps<MoveLocalFilesParams>>(({ args }) => {
  const operations = toArgList(args?.operations);

  return (
    <Flexbox gap={8}>
      <Text>Move {operations.length} item(s):</Text>
      <Flexbox gap={4}>
        {operations.map((op, i) => (
          <Flexbox horizontal align={'center'} gap={8} key={i} style={{ fontSize: 12 }}>
            <Text code ellipsis as={'span'} fontSize={12} style={{ maxWidth: 200 }}>
              {op.source}
            </Text>
            <ArrowRight size="1em" />
            <Text code ellipsis as={'span'} fontSize={12} style={{ maxWidth: 200 }}>
              {op.destination}
            </Text>
          </Flexbox>
        ))}
      </Flexbox>
    </Flexbox>
  );
});

export default MoveLocalFiles;
