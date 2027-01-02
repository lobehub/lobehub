'use client';

import { Block, Center, Spin } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import React, { memo } from 'react';

import { AsyncTaskStatus } from '@/types/asyncTask';

import { ActionButtons } from './ActionButtons';
import { ElapsedTime } from './ElapsedTime';
import { generationItemMarker } from './markers.stylex';
import { styles } from './styles';
import { type LoadingStateProps } from './types';
import { getThumbnailMaxWidth } from './utils';

// Loading state component
export const LoadingState = memo<LoadingStateProps>(
  ({ generation, generationBatch, aspectRatio, onDelete }) => {
    const isGenerating =
      generation.task.status === AsyncTaskStatus.Processing ||
      generation.task.status === AsyncTaskStatus.Pending;

    return (
      <Block
        align={'center'}
        justify={'center'}
        variant={'filled'}
        className={
          stylex.props(
            generationItemMarker,
            styles.placeholderContainer,
            styles.placeholderContainerLoading,
          ).className
        }
        style={{
          aspectRatio,
          maxWidth: getThumbnailMaxWidth(generation, generationBatch),
        }}
      >
        <div {...stylex.props(styles.placeholderContainer, styles.placeholderContainerLoading)} />
        <Center gap={8} style={{ zIndex: 2 }}>
          <Spin size="large" variant="network" />
          <ElapsedTime generationId={generation.id} isActive={isGenerating} />
        </Center>
        <ActionButtons onDelete={onDelete} />
      </Block>
    );
  },
);

LoadingState.displayName = 'LoadingState';
