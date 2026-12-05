import { Accordion, Divider, Flexbox, Tabs } from '@lobehub/ui';
import { memo, useState } from 'react';

import type { CanvasView, CanvasViewContext } from '../element';
import { gridLayout, gridTemplate } from './grid';
import { FlowSlot, NodesSlot, Slot } from './shared';

const TabsView = memo<{ context: CanvasViewContext }>(({ context }) => {
  const tabs = context.items.filter((item) => item.tag === 'lobe-tab');
  const [active, setActive] = useState<string | undefined>(
    (context.props.value as string | undefined) ?? tabs[0]?.attrs.value,
  );
  return (
    <Tabs
      activeKey={active}
      items={tabs.map((tab) => ({
        children: <NodesSlot nodes={tab.nodes} />,
        key: tab.attrs.value,
        label: tab.attrs.label,
      }))}
      onChange={(key) => {
        setActive(key);
        context.change(key);
      }}
    />
  );
});

export const layoutViews: Record<string, CanvasView> = {
  'lobe-accordion': ({ items }) => {
    const sections = items.filter((item) => item.tag === 'lobe-accordion-item');
    return (
      <div data-lobe-canvas-block="">
        <Accordion
          variant={'a2ui'}
          defaultValue={sections.flatMap((section, index) =>
            'open' in section.attrs ? [`s${index}`] : [],
          )}
          items={sections.map((section, index) => ({
            children: <NodesSlot nodes={section.nodes} />,
            key: `s${index}`,
            title: section.attrs.title,
          }))}
        />
      </div>
    );
  },
  'lobe-card': ({ props, slot }) => (
    <div
      data-lobe-canvas-card={props.variant ?? 'outlined'}
      style={props.padding === undefined ? undefined : { padding: props.padding }}
    >
      {props.title && <div data-lobe-canvas-card-title="">{props.title}</div>}
      <div data-lobe-canvas-card-body="">
        <FlowSlot slot={slot} />
      </div>
    </div>
  ),
  'lobe-divider': ({ props }) => <Divider dashed={props.dashed} />,
  'lobe-flex': ({ props, slot }) => (
    <Flexbox
      align={props.align}
      gap={props.gap ?? 12}
      horizontal={props.horizontal}
      justify={props.justify}
      wrap={props.wrap ? 'wrap' : undefined}
    >
      <Slot slot={slot} />
    </Flexbox>
  ),
  'lobe-grid': ({ props, slot }) => {
    const layout = gridLayout(props);
    const template = gridTemplate(layout, props.gap ?? 12);
    return (
      <div
        data-lobe-canvas-grid={template === undefined ? layout.columns : 'auto'}
        style={{
          ...(props.gap === undefined ? {} : { gap: props.gap }),
          ...(template === undefined ? {} : { gridTemplateColumns: template }),
        }}
      >
        <Slot slot={slot} />
      </div>
    );
  },
  'lobe-tabs': (context) => <TabsView context={context} />,
};
