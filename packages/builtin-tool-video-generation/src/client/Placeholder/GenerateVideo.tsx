'use client';

import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinPlaceholderProps } from '@lobechat/types';
import { Center } from '@lobehub/ui';
import { memo } from 'react';

import type { GenerateVideoParams } from '../../types';
import { GenerationProgress } from '../components/GenerationProgress';

interface GenerateVideoPlaceholderProps extends BuiltinPlaceholderProps<GenerateVideoParams> {
  toolCallId?: string;
}

export const GenerateVideoPlaceholder = memo<GenerateVideoPlaceholderProps>(
  ({ args, toolCallId }) => {
    return (
      <ToolResult>
        <ToolResultSection maxHeight={false}>
          <Center style={{ minHeight: 160 }}>
            <GenerationProgress
              estimatedDurationMs={args?.estimatedDurationMs}
              toolCallId={toolCallId}
            />
          </Center>
        </ToolResultSection>
      </ToolResult>
    );
  },
);

GenerateVideoPlaceholder.displayName = 'GenerateVideoPlaceholder';
