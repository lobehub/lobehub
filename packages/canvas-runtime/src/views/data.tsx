import { Descriptions, Progress, Steps, Table } from '@lobehub/ui';
import { StatCard } from '@lobehub/ui/dashboard';

import type { CanvasView } from '../element';
import { formatValue } from '../format';
import { pageLocale } from '../locale';
import { canvasIcon } from './icon';
import { stepItems } from './recordItems';
import { asArray } from './shared';
import { statValue } from './statValue';
import { toTableColumns } from './tableColumns';

const valueTone = (tone: unknown) => {
  switch (tone) {
    case 'negative': {
      return 'danger';
    }
    case 'warning': {
      return 'warning';
    }
    default: {
      return undefined;
    }
  }
};

export const dataViews: Record<string, CanvasView> = {
  'lobe-descriptions': ({ props }) => (
    <div data-lobe-canvas-block="">
      <Descriptions
        column={props.columns ?? 2}
        title={props.title}
        variant={'a2ui'}
        items={asArray(props.items).map((item, index) => ({
          children: formatValue(item.value),
          hint: item.hint,
          key: String(index),
          label: item.label,
        }))}
      />
    </div>
  ),
  'lobe-progress': ({ props }) => (
    <div data-lobe-canvas-block="">
      <Progress
        caption={props.caption ?? false}
        label={props.label}
        percent={props.percent ?? 0}
        status={props.status}
        type={props.type}
        variant={'a2ui'}
      />
    </div>
  ),
  'lobe-stat': ({ props }) => (
    <StatCard
      delta={props['trend-text']}
      direction={props.trend}
      hint={props.caption}
      label={props.title ?? ''}
      mark={canvasIcon(props.icon)}
      value={statValue(props)}
      valueTone={valueTone(props.tone)}
      variant={'a2ui'}
    />
  ),
  'lobe-steps': ({ props }) => (
    <div data-lobe-canvas-block="">
      <Steps
        items={props.vertical ? stepItems(asArray(props.items)) : asArray(props.items)}
        orientation={props.vertical ? 'vertical' : 'horizontal'}
        variant={props.vertical ? 'a2ui' : 'default'}
      />
    </div>
  ),
  'lobe-table': ({ props }) => {
    const data = asArray(props.data).map((row, index) => ({ __key: String(index), ...row }));
    const columns = toTableColumns(asArray(props.columns), data, pageLocale());
    return (
      <div data-lobe-canvas-block="">
        <Table
          columns={columns}
          dataSource={data}
          rowKey={'__key'}
          scroll={{ x: true }}
          searchable={props.searchable}
          size={'middle'}
          title={props.title ? () => props.title : undefined}
          variant={'a2ui'}
          pagination={
            typeof props['page-size'] === 'number' ? { pageSize: props['page-size'] } : false
          }
        />
      </div>
    );
  },
};
