import { Alert, Badge, Tag } from '@lobehub/ui';

import type { CanvasView } from '../element';
import { Slot } from './shared';

export const textViews: Record<string, CanvasView> = {
  'lobe-alert': ({ props, slot }) => (
    <Alert
      description={<Slot slot={slot} />}
      title={props.title}
      type={props.type ?? 'info'}
      variant={'a2ui'}
    />
  ),
  'lobe-badge': ({ props }) => (
    <Badge count={props.count} status={props.status} text={props.text} />
  ),
  'lobe-tag': ({ props, slot }) => (
    <Tag color={props.color} shape={'round'} variant={'a2ui'}>
      <Slot slot={slot} />
    </Tag>
  ),
};
