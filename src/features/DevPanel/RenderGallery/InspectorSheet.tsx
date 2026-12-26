'use client';

import { Flexbox, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';

import StatusIndicator from '@/features/Conversation/Messages/AssistantGroup/Tool/Inspector/StatusIndicator';

import { deriveFixtureProps, LIFECYCLE_MODE_LABEL, type LifecycleMode } from './lifecycleMode';
import { ToolInspectorSlot } from './toolSurfaces';
import type { ToolsetEntry } from './useDevtoolsEntries';

/** The modes a title row looks different in. */
const MODES: LifecycleMode[] = ['streaming', 'loading', 'success', 'error'];

const styles = stylex.create({
  bar: {
    backgroundColor: cssVar.colorBgContainer,
    insetBlockStart: 0,
    paddingBlock: 12,
    paddingInline: 16,
    position: 'sticky',
    zIndex: 1,
  },
  root: { height: '100%', overflow: 'auto' },
  row: { maxWidth: 720, minWidth: 0 },
  toolset: { paddingBlock: 12, paddingInline: 16 },
});

/**
 * Every tool's title row under one another, as a conversation stacks them: a row that does not
 * follow the shared look stands out here, and nowhere else.
 */
const InspectorSheet = ({ toolsets }: { toolsets: ToolsetEntry[] }) => {
  const [mode, setMode] = useState<LifecycleMode>('success');

  return (
    <div data-testid={'inspector-sheet'} {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.bar)}>
        <Tabs
          activeKey={mode}
          items={MODES.map((value) => ({ key: value, label: LIFECYCLE_MODE_LABEL[value] }))}
          size={'small'}
          onChange={(key) => setMode(key as LifecycleMode)}
        />
      </div>
      {toolsets.map(({ apis, identifier, toolsetName }) => (
        <Flexbox gap={6} key={identifier} {...stylex.props(styles.toolset)}>
          <Text fontSize={12} type={'secondary'}>
            {toolsetName}
          </Text>
          {apis
            .filter(({ inspector }) => !!inspector)
            .flatMap((api) =>
              api.fixture.variants.map((variant) => {
                const derived = deriveFixtureProps(variant, mode);
                const busy = derived.isLoading || derived.isArgumentsStreaming;
                return (
                  <Flexbox
                    allowShrink
                    horizontal
                    align={'center'}
                    data-api={`${identifier}/${api.apiName}`}
                    gap={6}
                    key={`${api.apiName}:${variant.id}`}
                    {...stylex.props(styles.row)}
                  >
                    <StatusIndicator
                      isToolExecuting={busy}
                      result={busy ? undefined : { content: 'ok', error: derived.pluginError }}
                    />
                    <ToolInspectorSlot api={api} derived={derived} variant={variant} />
                  </Flexbox>
                );
              }),
            )}
        </Flexbox>
      ))}
    </div>
  );
};

export default InspectorSheet;
