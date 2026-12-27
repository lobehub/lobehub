'use client';

import { Checkbox, Flexbox, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';

import { ConversationProvider } from '@/features/Conversation';
import StatusIndicator from '@/features/Conversation/Messages/AssistantGroup/Tool/Inspector/StatusIndicator';

import { DEVTOOLS_AGENT_ID } from './fixtures';
import { deriveFixtureProps, LIFECYCLE_MODE_LABEL, type LifecycleMode } from './lifecycleMode';
import { ToolBodySlot, ToolInspectorSlot } from './toolSurfaces';
import type { ToolsetEntry } from './useDevtoolsEntries';

const CONTEXT = { agentId: DEVTOOLS_AGENT_ID, topicId: 'devtools-inspector-sheet' };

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
  call: { maxWidth: 720, minWidth: 0, paddingBlock: 8 },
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
  const [expanded, setExpanded] = useState(false);

  return (
    <div data-testid={'inspector-sheet'} {...stylex.props(styles.root)}>
      <Flexbox horizontal align={'center'} gap={16} {...stylex.props(styles.bar)}>
        <Tabs
          activeKey={mode}
          items={MODES.map((value) => ({ key: value, label: LIFECYCLE_MODE_LABEL[value] }))}
          size={'small'}
          onChange={(key) => setMode(key as LifecycleMode)}
        />
        <Checkbox
          checked={expanded}
          style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
          onChange={setExpanded}
        >
          Expanded
        </Checkbox>
      </Flexbox>
      {/* Some renders read the conversation they are in. */}
      <ConversationProvider context={CONTEXT} messages={[]}>
        {toolsets.map(({ apis, identifier, toolsetName }) => (
          <Flexbox gap={6} key={identifier} {...stylex.props(styles.toolset)}>
            <Text fontSize={12} type={'secondary'}>
              {toolsetName}
            </Text>
            {apis
              .filter(({ inspector, render }) => !!inspector && (!expanded || !!render))
              .flatMap((api) =>
                api.fixture.variants.map((variant) => {
                  const derived = deriveFixtureProps(variant, mode);
                  const busy = derived.isLoading || derived.isArgumentsStreaming;
                  const key = `${api.apiName}:${variant.id}`;
                  const title = (
                    <Flexbox
                      allowShrink
                      horizontal
                      align={'center'}
                      gap={6}
                      key={key}
                      {...stylex.props(styles.row)}
                    >
                      <StatusIndicator
                        isToolExecuting={busy}
                        result={busy ? undefined : { content: 'ok', error: derived.pluginError }}
                      />
                      <ToolInspectorSlot api={api} derived={derived} variant={variant} />
                    </Flexbox>
                  );
                  if (!expanded) return title;

                  return (
                    <Flexbox
                      data-api={`${identifier}/${key}`}
                      gap={8}
                      key={key}
                      {...stylex.props(styles.call)}
                    >
                      {title}
                      <ToolBodySlot
                        hideMissing
                        api={api}
                        derived={derived}
                        messageId={`sheet-${identifier}-${key}`}
                        mode={mode}
                        toolCallId={`sheet-${identifier}-${key}-tool`}
                      />
                    </Flexbox>
                  );
                }),
              )}
          </Flexbox>
        ))}
      </ConversationProvider>
    </div>
  );
};

export default InspectorSheet;
