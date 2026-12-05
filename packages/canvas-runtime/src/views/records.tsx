import {
  Agenda,
  Avatar,
  AvatarGroup,
  ComparisonTable,
  EntityCard,
  Flexbox,
  ImageGallery,
  List,
  Rate,
  Steps,
} from '@lobehub/ui';
import { MetricStrip } from '@lobehub/ui/dashboard';

import type { CanvasView } from '../element';
import { pageLocale } from '../locale';
import { canvasIcon } from './icon';
import { galleryImages, listItems, statGroupItems, timelineItems } from './recordItems';
import { asArray, NodesSlot } from './shared';

const AVATAR_SIZE = { lg: 48, md: 36, sm: 28 } as const;

export const recordViews: Record<string, CanvasView> = {
  'lobe-agenda': ({ props }) => (
    <div data-lobe-canvas-block="">
      <Agenda
        days={asArray(props.days)}
        locale={pageLocale()}
        title={props.title}
        variant={'a2ui'}
      />
    </div>
  ),
  'lobe-avatar': ({ props }) => (
    <Flexbox horizontal align={'center'} gap={10}>
      <Avatar
        fallbackVariant={'text'}
        shape={props.shape ?? 'circle'}
        size={AVATAR_SIZE[props.size as keyof typeof AVATAR_SIZE] ?? AVATAR_SIZE.md}
        title={props.name}
        avatar={
          props.src ? (
            <img
              alt={props.name ?? ''}
              src={props.src}
              style={{ height: '100%', objectFit: 'cover', width: '100%' }}
            />
          ) : (
            props.name
          )
        }
      />
      {(props.name || props.subtitle) && (
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          {props.name && <span data-lobe-canvas-avatar-name="">{props.name}</span>}
          {props.subtitle && <span data-lobe-canvas-muted="">{props.subtitle}</span>}
        </Flexbox>
      )}
    </Flexbox>
  ),
  'lobe-avatar-group': ({ props }) => (
    <AvatarGroup
      label={props.label}
      max={props.max ?? 5}
      variant={'a2ui'}
      items={asArray(props.people).map((person, index) => ({
        avatar: person.name,
        key: String(index),
        title: person.name,
      }))}
    />
  ),
  'lobe-comparison-table': ({ props }) => (
    <div data-lobe-canvas-block="">
      <ComparisonTable
        highlight={props.highlight}
        options={asArray(props.options)}
        rows={asArray(props.rows)}
        title={props.title}
        variant={'a2ui'}
      />
    </div>
  ),
  'lobe-entity-card': ({ props }) => (
    <EntityCard
      badge={props.badge}
      description={props.description}
      href={props.href}
      image={props['image-src']}
      imageAlt={props.title}
      layout={props.layout}
      meta={props.meta}
      rating={props.rating}
      ratingCount={props['rating-count']}
      subtitle={props.subtitle}
      title={props.title ?? ''}
      variant={'a2ui'}
    />
  ),
  'lobe-image-gallery': ({ items, props }) => (
    <ImageGallery columns={props.columns} images={galleryImages(items)} variant={'a2ui'} />
  ),
  'lobe-list': ({ items, props }) => (
    <List
      connector={props.connector === 'line' ? 'solid' : 'none'}
      direction={props.direction}
      marker={props.marker ?? 'bullet'}
      start={props.start}
      variant={'a2ui'}
      items={listItems(items).map(({ detail, icon, ...item }) => ({
        ...item,
        children: detail ? <NodesSlot nodes={detail} /> : undefined,
        icon: canvasIcon(icon),
      }))}
    />
  ),
  'lobe-rating': ({ props }) => (
    <Rate
      allowHalf
      readOnly
      label={props.label}
      reviewCount={props.count}
      value={props.value ?? 0}
      variant={'a2ui'}
    />
  ),
  'lobe-stat-group': ({ props }) => (
    <MetricStrip items={statGroupItems(asArray(props.items))} variant={'a2ui'} />
  ),
  'lobe-timeline': ({ props }) => (
    <div data-lobe-canvas-block="">
      <Steps
        items={timelineItems(asArray(props.items))}
        orientation={'vertical'}
        variant={'a2ui'}
      />
    </div>
  ),
};
